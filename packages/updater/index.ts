import { context, wLogger } from '@tosu/common';
import { IncomingMessage, ServerResponse } from 'http';

export const checkUpdates = async (_from: 'autoUpdater' | 'startup') => {
    context.updateVersion = context.currentVersion;
    wLogger.info(
        `Upstream auto-update is disabled in this Torii-compatible fork (%v${context.currentVersion}%)`
    );
    return new Error('Auto-update disabled in Torii fork');
};

export const autoUpdater = async (
    from: 'server' | 'startup',
    res?: ServerResponse<IncomingMessage>
) => {
    context.updateVersion = context.currentVersion;
    if (from === 'server' && res) {
        res.setHeader('Content-Type', 'application/json');
        res.end('{"status":"disabled_in_torii_fork"}');
    }
    return;
};
