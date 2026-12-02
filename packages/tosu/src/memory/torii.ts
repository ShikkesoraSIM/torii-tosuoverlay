import { GameState, UserLoginStatus } from '@tosu/common';
import { Process } from 'tsprocess';

import type { AbstractInstance } from '@/instances';
import { AbstractMemory } from '@/memory';
import type {
    IAudioVelocityBase,
    IGameplay,
    IGlobal,
    IGlobalPrecise,
    IHitErrors,
    IKeyOverlay,
    ILeaderboard,
    IMP3Length,
    IMenu,
    IRankedPlay,
    IResultScreen,
    IRoom,
    ISettings,
    ITourney,
    ITourneyChat,
    ITourneyUser,
    IUser,
    ScanPatterns
} from '@/memory/types';
import { defaultStatistics } from '@/states/gameplay';
import type { ITourneyManagerChatItem } from '@/states/tourney';
import type { Statistics } from '@/states/types';
import { calculateMods, defaultCalculatedMods } from '@/utils/osuMods';
import type { CalculateMods } from '@/utils/osuMods.types';
import type {
    ToriiModEntry,
    ToriiPipeEnvelope,
    ToriiSnapshotPayload
} from '@/utils/toriiPipe';

function mapToriiStateToGameState(stateName?: string, stateNumber?: number): number {
    switch (stateName) {
        case 'Play':
        case 'Replay':
        case 'Spectating':
            return GameState.play;
        case 'ResultsScreen':
            return GameState.resultScreen;
        case 'SelectPlay':
            return GameState.selectPlay;
        default:
            if (stateNumber === 2) return GameState.play;
            if (stateNumber === 7) return GameState.resultScreen;
            return GameState.selectPlay;
    }
}

function buildCalculatedMods(
    modList?: ToriiModEntry[],
    speedRate?: number
): CalculateMods {
    if (!Array.isArray(modList) || modList.length === 0) {
        const base = Object.assign({}, defaultCalculatedMods);
        if (typeof speedRate === 'number' && Number.isFinite(speedRate) && speedRate > 0) {
            base.rate = speedRate;
        }
        return base;
    }

    const cloned = modList
        .filter((m) => m && typeof m.acronym === 'string' && m.acronym.length > 0)
        .map((m) => ({
            acronym: m.acronym.toUpperCase(),
            ...(m.settings && Object.keys(m.settings).length > 0
                ? { settings: Object.assign({}, m.settings) }
                : {})
        }));

    const calculated = calculateMods(cloned as any, true);
    if (calculated instanceof Error) {
        const fallback = Object.assign({}, defaultCalculatedMods);
        if (typeof speedRate === 'number' && Number.isFinite(speedRate) && speedRate > 0) {
            fallback.rate = speedRate;
        }
        return fallback;
    }

    if (typeof speedRate === 'number' && Number.isFinite(speedRate) && speedRate > 0) {
        calculated.rate = speedRate;
    }

    return calculated;
}

function mapToriiHitsToStatistics(
    hits?: ToriiSnapshotPayload['play'] extends infer P
        ? P extends { hits?: infer H }
            ? H
            : never
        : never
): Statistics {
    return Object.assign({}, defaultStatistics, {
        perfect: hits?.geki ?? 0,
        great: hits?.['300'] ?? 0,
        good: hits?.katu ?? 0,
        ok: hits?.['100'] ?? 0,
        meh: hits?.['50'] ?? 0,
        miss: hits?.['0'] ?? 0
    });
}

export class ToriiMemory extends AbstractMemory<Record<string, number>> {
    patterns: Record<string, number> = {};

    private latestEnvelope: ToriiPipeEnvelope | null = null;
    private cachedFolder: string = '';
    private cachedFilename: string = '';
    private cachedMapHash: string = '';
    private cachedObjectCount: number = 0;
    private cachedMp3Length: number = 0;
    private cachedHitErrors: number[] = [];

    constructor(process: Process, instance: AbstractInstance) {
        super(process, instance);
    }

    setSnapshot(envelope: ToriiPipeEnvelope) {
        this.latestEnvelope = envelope;
        const hitErrors = envelope.payload?.play?.hitErrorArray;
        this.cachedHitErrors = Array.isArray(hitErrors) ? hitErrors : [];
    }

    setCachedBeatmap(
        hash: string,
        folder: string,
        filename: string
    ) {
        this.cachedMapHash = hash;
        this.cachedFolder = folder;
        this.cachedFilename = filename;
    }

    setParsedBeatmapMetrics(objectCount: number, mp3Length: number) {
        this.cachedObjectCount = objectCount;
        this.cachedMp3Length = mp3Length;
    }

    getLatestPayload(): ToriiSnapshotPayload | null {
        return this.latestEnvelope?.payload ?? null;
    }

    getLatestHash(): string {
        return (
            this.latestEnvelope?.hash ||
            this.latestEnvelope?.payload?.beatmap?.hash ||
            ''
        );
    }

    getScanPatterns(): ScanPatterns {
        return {};
    }

    audioVelocityBase(): IAudioVelocityBase {
        return [];
    }

    user(): IUser {
        return {
            name: 'Torii Player',
            accuracy: 0,
            rankedScore: 0,
            id: 0,
            level: 0,
            playCount: 0,
            playMode: this.latestEnvelope?.payload?.beatmap?.mode_int ?? 0,
            rank: 0,
            countryCode: 0,
            performancePoints: 0,
            rawBanchoStatus: 0,
            backgroundColour: 0,
            rawLoginStatus: UserLoginStatus.connected,
            matchmaking: null
        };
    }

    global(): IGlobal {
        const payload = this.latestEnvelope?.payload;
        if (!payload) {
            return 'not-ready';
        }

        const stateName = payload.state?.name;
        const menuMods = buildCalculatedMods(
            payload.menu?.mods?.list,
            payload.menu?.speedRate
        );

        return {
            isWatchingReplay:
                stateName === 'Replay' || stateName === 'Spectating',
            isReplayUiHidden: false,
            isMultiSpectating: stateName === 'Spectating',
            showInterface: true,
            chatStatus: 0,
            gameTime: payload.beatmap?.time?.live ?? 0,
            menuMods,
            skinFolder: '',
            memorySongsFolder: ''
        };
    }

    globalPrecise(): IGlobalPrecise {
        const payload = this.latestEnvelope?.payload;
        if (!payload) {
            return {
                status: GameState.selectPlay,
                time: 0
            };
        }

        return {
            status: mapToriiStateToGameState(
                payload.state?.name,
                payload.state?.number
            ),
            time: payload.beatmap?.time?.live ?? 0
        };
    }

    menu(previousChecksum: string): IMenu {
        const payload = this.latestEnvelope?.payload;
        if (!payload || !payload.beatmap) {
            return 'not-ready';
        }

        const b = payload.beatmap;
        const checksum = this.getLatestHash();
        const gamemode = typeof b.mode_int === 'number' ? b.mode_int : 0;

        if (!checksum) {
            return 'not-ready';
        }

        if (
            previousChecksum === checksum &&
            this.cachedMapHash === checksum &&
            this.cachedFilename !== ''
        ) {
            return {
                type: 'checksum',
                gamemode,
                rankedStatus: 4
            };
        }

        const parsedMapId = Number.parseInt(String(b.id ?? ''), 10);
        const mapID = Number.isFinite(parsedMapId) ? parsedMapId : 0;
        const setID = typeof b.set === 'number' && Number.isFinite(b.set) ? b.set : -1;

        const hasCachedFile = this.cachedMapHash === checksum && this.cachedFilename !== '';

        return {
            type: 'update',
            gamemode,
            checksum,
            filename: hasCachedFile ? this.cachedFilename : '',
            plays: 0,
            artist: b.artist || '',
            artistOriginal: b.artist || '',
            title: b.title || '',
            titleOriginal: b.title || '',
            ar: typeof b.ar === 'number' ? b.ar : 0,
            cs: typeof b.cs === 'number' ? b.cs : 0,
            hp: typeof b.hp === 'number' ? b.hp : 0,
            od: typeof b.od === 'number' ? b.od : 0,
            audioFilename: '',
            audioFileMimetype: '',
            backgroundFilename: '',
            backgroundFileMimetype: '',
            folder: hasCachedFile ? this.cachedFolder : '',
            creator: b.mapper || '',
            difficulty: b.version || '',
            mapID,
            setID,
            rankedStatus: 4,
            objectCount: this.cachedObjectCount
        };
    }

    mp3Length(): IMP3Length {
        return this.cachedMp3Length;
    }

    gameplay(): IGameplay {
        const payload = this.latestEnvelope?.payload;
        if (!payload || !payload.play) {
            return 'not-ready';
        }

        const play = payload.play;
        const mods = buildCalculatedMods(
            play.mods?.list ?? payload.menu?.mods?.list,
            play.speedRate ?? payload.menu?.speedRate
        );
        const mode = payload.beatmap?.mode_int ?? 0;
        const stats = mapToriiHitsToStatistics(play.hits);
        const normalizedHp = Math.max(
            0,
            Math.min(1, typeof play.healthBar?.normal === 'number' ? play.healthBar.normal : 1)
        );
        const hp200 = normalizedHp * 200;

        return {
            failed: Boolean(play.failed),
            retries: 0,
            playerName: 'Torii Player',
            mods,
            mode,
            score: typeof play.score === 'number' ? play.score : 0,
            playerHPSmooth: hp200,
            playerHP: hp200,
            accuracy:
                typeof play.accuracy === 'number' && Number.isFinite(play.accuracy)
                    ? play.accuracy
                    : 100,
            statistics: stats,
            maximumStatistics: Object.assign({}, defaultStatistics),
            combo: play.combo?.current ?? 0,
            maxCombo: play.combo?.max ?? 0
        };
    }

    resultScreen(): IResultScreen {
        const payload = this.latestEnvelope?.payload;
        if (!payload) {
            return 'not-ready';
        }

        const play = payload.play;
        const mods = buildCalculatedMods(
            play?.mods?.list ?? payload.menu?.mods?.list,
            play?.speedRate ?? payload.menu?.speedRate
        );
        const mode = payload.beatmap?.mode_int ?? 0;
        const stats = mapToriiHitsToStatistics(play?.hits);

        return {
            onlineId: 0,
            playerName: 'Torii Player',
            mods,
            mode,
            accuracy:
                typeof play?.accuracy === 'number' && Number.isFinite(play.accuracy)
                    ? play.accuracy
                    : 100,
            maxCombo: play?.combo?.max ?? 0,
            score: play?.score ?? 0,
            statistics: stats,
            maximumStatistics: Object.assign({}, defaultStatistics),
            date: this.latestEnvelope?.capturedAt || new Date().toISOString()
        };
    }

    keyOverlay(_mode: number): IKeyOverlay {
        return '';
    }

    hitErrors(last: number): IHitErrors {
        const current = this.cachedHitErrors;
        if (current.length === 0) {
            return { index: 0, array: [] };
        }
        if (last >= current.length) {
            return { index: current.length, array: [] };
        }
        return {
            index: current.length,
            array: current.slice(last)
        };
    }

    tourney(): ITourney {
        return 'not-ready';
    }

    tourneyChat(_messages: ITourneyManagerChatItem[]): ITourneyChat {
        return [];
    }

    tourneyUser(): ITourneyUser {
        return 'not-ready';
    }

    leaderboard(_mode: number): ILeaderboard {
        return [false, undefined, []];
    }

    rankedPlay(): IRankedPlay {
        return 'not-ready';
    }

    room(): IRoom {
        return 'not-ready';
    }

    settings(): ISettings {
        return {};
    }
}
