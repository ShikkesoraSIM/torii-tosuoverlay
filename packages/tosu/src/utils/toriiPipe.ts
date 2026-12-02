import net from 'node:net';

const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

export interface ToriiModEntry {
    acronym: string;
    settings?: Record<string, unknown>;
}

export interface ToriiSnapshotPayload {
    toriiProcessId?: number;
    state?: {
        name?: string;
        number?: number;
    };
    game?: {
        paused?: boolean;
        focused?: boolean;
    };
    beatmap?: {
        id?: string | number;
        hash?: string;
        set?: number;
        artist?: string;
        title?: string;
        version?: string;
        mapper?: string;
        bpm?: number;
        mode_int?: number;
        cs?: number;
        od?: number;
        ar?: number;
        hp?: number;
        time?: {
            live?: number;
        };
    };
    menu?: {
        mods?: {
            list?: ToriiModEntry[];
        };
        speedRate?: number;
    };
    play?: {
        mods?: {
            list?: ToriiModEntry[];
        };
        speedRate?: number;
        score?: number;
        accuracy?: number;
        combo?: {
            current?: number;
            max?: number;
        };
        healthBar?: {
            normal?: number;
        };
        hits?: {
            geki?: number;
            '300'?: number;
            katu?: number;
            '100'?: number;
            '50'?: number;
            '0'?: number;
        };
        hitErrorArray?: number[];
        unstableRate?: number;
        failed?: boolean;
    };
}

export interface ToriiPipeEnvelope {
    schema: number;
    processId: number;
    capturedAt?: string;
    hash?: string;
    payload?: ToriiSnapshotPayload;
    rawBeatmap?: string | null;
    error?: string | null;
}

export function getToriiPipePath(pid: number): string {
    return `\\\\.\\pipe\\Torii.Overlay.v1.${pid}`;
}

export function queryToriiPipe(
    pid: number,
    command: 'snapshot' | 'beatmap',
    hash?: string,
    timeoutMs: number = 1500
): Promise<ToriiPipeEnvelope> {
    return new Promise((resolve, reject) => {
        if (process.platform !== 'win32') {
            reject(new Error('Torii Named Pipe is only supported on Windows'));
            return;
        }

        const pipePath = getToriiPipePath(pid);
        const requestObj =
            hash !== undefined
                ? { schema: 1, command, hash }
                : { schema: 1, command };
        const requestBody = Buffer.from(JSON.stringify(requestObj), 'utf8');
        const requestFrame = Buffer.allocUnsafe(4 + requestBody.length);
        requestFrame.writeInt32LE(requestBody.length, 0);
        requestBody.copy(requestFrame, 4);

        let settled = false;
        let expectedLength: number | null = null;
        const chunks: Buffer[] = [];
        let totalBytes = 0;

        const finish = (err: Error | null, result?: ToriiPipeEnvelope) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            socket.removeAllListeners();
            if (!socket.destroyed) {
                socket.destroy();
            }
            if (err) {
                reject(err);
            } else {
                resolve(result!);
            }
        };

        const socket = net.createConnection(pipePath);

        const timer = setTimeout(() => {
            finish(new Error(`Torii pipe timeout (${command}, pid=${pid})`));
        }, timeoutMs);

        socket.once('connect', () => {
            socket.write(requestFrame);
        });

        socket.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
            totalBytes += chunk.length;

            if (expectedLength === null && totalBytes >= 4) {
                const combined =
                    chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, totalBytes);
                expectedLength = combined.readInt32LE(0);

                if (expectedLength <= 0 || expectedLength > MAX_RESPONSE_BYTES) {
                    finish(
                        new Error(
                            `Invalid Torii pipe response length: ${expectedLength}`
                        )
                    );
                    return;
                }
            }

            if (expectedLength !== null && totalBytes >= 4 + expectedLength) {
                const combined =
                    chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, totalBytes);
                const jsonText = combined
                    .subarray(4, 4 + expectedLength)
                    .toString('utf8');

                try {
                    const parsed = JSON.parse(jsonText) as ToriiPipeEnvelope;
                    if (parsed.schema !== 1 || parsed.processId !== pid) {
                        finish(
                            new Error(
                                `Torii pipe envelope mismatch (schema=${parsed.schema}, pid=${parsed.processId})`
                            )
                        );
                        return;
                    }
                    finish(null, parsed);
                } catch (parseErr) {
                    finish(
                        new Error(
                            `Failed to parse Torii pipe JSON: ${(parseErr as Error).message}`
                        )
                    );
                }
            }
        });

        socket.once('error', (err) => {
            finish(err);
        });

        socket.once('close', () => {
            if (!settled) {
                finish(new Error(`Torii pipe closed before complete response (${command})`));
            }
        });
    });
}
