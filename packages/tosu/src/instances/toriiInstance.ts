import {
    Bitness,
    ClientType,
    GameState,
    config,
    getCachePath,
    sleep,
    wLogger
} from '@tosu/common';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { AbstractInstance } from '@/instances';
import { ToriiMemory } from '@/memory/torii';
import { queryToriiPipe } from '@/utils/toriiPipe';

function sanitizeHashForPath(hash: string): string {
    return hash.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
}

export class ToriiInstance extends AbstractInstance {
    memory: ToriiMemory;

    private previousCombo: number = 0;
    private readonly mapsCacheDir: string;
    private lastPipeErrorLogAt: number = 0;
    private lastBeatmapFetchHash: string = '';
    private lastBeatmapFetchAt: number = 0;

    constructor(pid: number) {
        super(pid, Bitness.x64);

        this.client = ClientType.lazer;
        this.customServerEndpoint = 'toriinova.com';
        this.memory = new ToriiMemory(this.process, this);
        this.mapsCacheDir = path.join(getCachePath(), 'torii-maps');
    }

    override start(): boolean {
        wLogger.info(
            `%torii%`,
            `Attached to Torii process (PID %${this.pid}%) via Named Pipe (zero memory offsets)`
        );

        try {
            fs.mkdirSync(this.mapsCacheDir, { recursive: true });
        } catch (exc) {
            wLogger.error(
                `%torii%`,
                `Failed to create Torii map cache directory:`,
                (exc as Error).message
            );
            return false;
        }

        const { global } = this.getServices(['global']);
        global.setGameFolder(this.path || this.mapsCacheDir);
        global.setSongsFolder(this.mapsCacheDir);

        this.isReady = true;
        this.initiate();
        this.watchProcessHealth();
        return true;
    }

    private async ensureBeatmapCached(hash: string): Promise<boolean> {
        const safeHash = sanitizeHashForPath(hash);
        if (!safeHash) return false;

        const mapDir = path.join(this.mapsCacheDir, safeHash);
        const mapFile = path.join(mapDir, 'map.osu');

        if (fs.existsSync(mapFile)) {
            this.memory.setCachedBeatmap(hash, safeHash, 'map.osu');
            return true;
        }

        // Avoid hammering the pipe if the beatmap file is temporarily unavailable.
        const now = Date.now();
        if (
            this.lastBeatmapFetchHash === hash &&
            now - this.lastBeatmapFetchAt < 1000
        ) {
            return false;
        }
        this.lastBeatmapFetchHash = hash;
        this.lastBeatmapFetchAt = now;

        try {
            const envelope = await queryToriiPipe(this.pid, 'beatmap', hash, 3000);
            if (envelope.error || !envelope.rawBeatmap) {
                return false;
            }

            await fsp.mkdir(mapDir, { recursive: true });
            const tempFile = `${mapFile}.${process.pid}.${Date.now()}.tmp`;
            await fsp.writeFile(tempFile, envelope.rawBeatmap, 'utf8');
            await fsp.rename(tempFile, mapFile);

            this.memory.setCachedBeatmap(hash, safeHash, 'map.osu');
            return true;
        } catch (exc) {
            wLogger.debug(
                `%torii%`,
                `Failed to fetch beatmap %${hash}% from Torii pipe:`,
                (exc as Error).message
            );
            return false;
        }
    }

    async regularDataLoop(): Promise<void> {
        const { global, menu, beatmapPP, gameplay, resultScreen, user } =
            this.getServices([
                'global',
                'menu',
                'beatmapPP',
                'gameplay',
                'resultScreen',
                'user'
            ]);

        while (!this.isDestroyed) {
            try {
                const envelope = await queryToriiPipe(this.pid, 'snapshot', undefined, 1500);
                this.memory.setSnapshot(envelope);
                this.lastPipeErrorLogAt = 0;

                const hash = this.memory.getLatestHash();
                if (hash) {
                    await this.ensureBeatmapCached(hash);
                }

                global.updatePreciseState();
                const globalUpdate = global.updateState();
                if (globalUpdate === 'not-ready') {
                    await sleep(config.pollRate);
                    continue;
                }

                // Use Torii's exact paused boolean rather than inferring from playTime delta.
                const latestPayload = this.memory.getLatestPayload();
                if (latestPayload?.game && typeof latestPayload.game.paused === 'boolean') {
                    global.paused = latestPayload.game.paused;
                }

                const menuUpdate = menu.updateState();
                if (menuUpdate === 'not-ready') {
                    await sleep(config.pollRate);
                    continue;
                }

                if (global.status === GameState.resultScreen) {
                    resultScreen.updateState();
                }

                const currentMods =
                    global.status === GameState.play && !gameplay.isDefaultState
                        ? gameplay.mods
                        : global.status === GameState.resultScreen
                          ? resultScreen.mods
                          : global.menuMods;

                const currentMode =
                    global.status === GameState.play && !gameplay.isDefaultState
                        ? gameplay.mode
                        : global.status === GameState.resultScreen
                          ? resultScreen.mode
                          : menu.gamemode;

                const currentState = `${menu.checksum}:${currentMode}:${currentMods.checksum}:${menu.filename}`;
                if (
                    global.gameFolder &&
                    menu.filename &&
                    this.previousState !== currentState
                ) {
                    const metadataUpdate = beatmapPP.updateMapMetadata(
                        currentMods,
                        currentMode,
                        true
                    );
                    if (metadataUpdate !== 'not-ready') {
                        const attrs = beatmapPP.calculatedMapAttributes;
                        const objectCount =
                            attrs.circles +
                            attrs.sliders +
                            attrs.spinners +
                            attrs.holds;
                        const mp3Length = Math.max(beatmapPP.timings.full, 1000);
                        this.memory.setParsedBeatmapMetrics(objectCount, mp3Length);
                        menu.objectCount = objectCount;
                        menu.mp3Length = mp3Length;

                        beatmapPP.updateGraph();
                        this.previousState = currentState;
                    }
                }

                beatmapPP.updateEventsStatus(global.playTime, currentMods.rate);

                switch (global.status) {
                    case GameState.selectPlay:
                        if (!gameplay.isDefaultState) {
                            gameplay.init(undefined, 'torii-select');
                            resultScreen.init();
                            beatmapPP.resetAttributes();
                            this.previousTime = 0;
                            this.previousCombo = 0;
                        }
                        if (resultScreen.playerName) {
                            resultScreen.init();
                        }
                        break;

                    case GameState.play:
                        if (this.previousTime > global.playTime) {
                            gameplay.init(true, 'torii-retry');
                            beatmapPP.resetAttributes();
                        }

                        if (global.playTime <= beatmapPP.timings.firstObj) {
                            gameplay.resetQuick();
                            gameplay.resetHitErrors();
                        }

                        gameplay.updateHitErrors();
                        gameplay.updateState();

                        // Prefer Torii's exact ScoreProcessor unstable rate when present.
                        if (
                            typeof latestPayload?.play?.unstableRate === 'number' &&
                            Number.isFinite(latestPayload.play.unstableRate) &&
                            latestPayload.play.unstableRate > 0
                        ) {
                            gameplay.unstableRate = latestPayload.play.unstableRate;
                        }

                        if (this.previousCombo > gameplay.combo) {
                            gameplay.resetQuick();
                        }

                        this.previousTime = global.playTime;
                        this.previousCombo = gameplay.combo;
                        break;

                    case GameState.resultScreen:
                        resultScreen.updatePerformance();
                        break;

                    default:
                        gameplay.init(undefined, `torii-default-${global.status}`);
                        resultScreen.init();
                        break;
                }

                user.updateState();
            } catch (exc) {
                const now = Date.now();
                if (now - this.lastPipeErrorLogAt > 15_000) {
                    this.lastPipeErrorLogAt = now;
                    wLogger.warn(
                        `%torii%`,
                        `Waiting for Torii overlay pipe (enable "Allow local analysis overlays (Windows)" in Torii Settings -> Online -> Integrations):`,
                        (exc as Error).message
                    );
                }
            }

            await sleep(config.pollRate);
        }
    }

    async preciseDataLoop(): Promise<void> {
        const { global, gameplay } = this.getServices(['global', 'gameplay']);

        while (!this.isDestroyed) {
            try {
                if (global.status !== GameState.play) {
                    gameplay.resetKeyOverlay();
                }
            } catch {
                // ignore
            }

            await sleep(config.preciseDataPollRate);
        }
    }
}
