const fs = require('fs');
const os = require('os');
const path = require('path');

const DRIVE_FOLDER_NAME = 'CheatingDaddy';
const MAC_DRIVE_SUBDIRS = ['My Drive', '我的云端硬盘', 'Mon Drive', 'Mi unidad', 'Meine Ablage', 'Il mio Drive', 'Meu Drive', 'Mijn Drive'];
const SESSION_ID_RE = /^\d{1,16}$/;
const CONTEXT_KEYS = new Set([
    'customPrompt',
    'selectedProfile',
    'selectedLanguage',
    'selectedContextTemplate',
    'customContextTemplates',
    'googleDriveSyncEnabled',
    'googleDriveSyncDir',
]);

function detectGoogleDriveDirs(platform = process.platform, homeDir = os.homedir()) {
    const found = [];

    if (platform === 'darwin') {
        const cloudRoot = path.join(homeDir, 'Library', 'CloudStorage');
        if (fs.existsSync(cloudRoot)) {
            let entries = [];
            try {
                entries = fs.readdirSync(cloudRoot).filter(name => name.startsWith('GoogleDrive-'));
            } catch {
                entries = [];
            }
            for (const entry of entries) {
                const base = path.join(cloudRoot, entry);
                let mountMtime = 0;
                try {
                    mountMtime = fs.statSync(base).mtimeMs;
                } catch {
                    continue;
                }
                for (const sub of MAC_DRIVE_SUBDIRS) {
                    const candidate = path.join(base, sub);
                    try {
                        if (fs.statSync(candidate).isDirectory()) {
                            found.push({ path: path.join(candidate, DRIVE_FOLDER_NAME), mtime: mountMtime });
                            break;
                        }
                    } catch {
                        continue;
                    }
                }
            }
        }
    } else if (platform === 'win32') {
        const candidates = ['G:\\My Drive', 'H:\\My Drive', path.join(homeDir, 'Google Drive', 'My Drive'), path.join(homeDir, 'Google Drive')];
        for (const candidate of candidates) {
            try {
                const stat = fs.statSync(candidate);
                if (stat.isDirectory()) {
                    found.push({ path: path.join(candidate, DRIVE_FOLDER_NAME), mtime: stat.mtimeMs });
                }
            } catch {
                continue;
            }
        }
    } else {
        const candidates = [path.join(homeDir, 'Google Drive'), path.join(homeDir, 'google-drive')];
        for (const candidate of candidates) {
            try {
                const stat = fs.statSync(candidate);
                if (stat.isDirectory()) {
                    found.push({ path: path.join(candidate, DRIVE_FOLDER_NAME), mtime: stat.mtimeMs });
                }
            } catch {
                continue;
            }
        }
    }

    return found.sort((a, b) => b.mtime - a.mtime).map(item => item.path);
}

function resolveConfiguredDir(rawDir) {
    if (typeof rawDir !== 'string') return null;
    const trimmed = rawDir.trim();
    if (!trimmed) return null;
    if (trimmed.includes('\0')) return null;
    const expanded = trimmed.startsWith('~/') ? path.join(os.homedir(), trimmed.slice(2)) : trimmed;
    if (!path.isAbsolute(expanded)) return null;
    const normalized = path.normalize(expanded);
    const parent = path.dirname(normalized);
    return fs.existsSync(parent) ? normalized : null;
}

function resolveDriveRoot(preferences = {}, platform = process.platform, homeDir = os.homedir()) {
    if (preferences.googleDriveSyncEnabled !== true) return null;

    const configured = typeof preferences.googleDriveSyncDir === 'string' ? preferences.googleDriveSyncDir.trim() : '';
    if (configured) {
        return resolveConfiguredDir(configured);
    }

    const detected = detectGoogleDriveDirs(platform, homeDir);
    return detected.length > 0 ? detected[0] : null;
}

function getDriveSyncStatus(preferences = {}) {
    return {
        enabled: preferences.googleDriveSyncEnabled === true,
        configuredDir: typeof preferences.googleDriveSyncDir === 'string' ? preferences.googleDriveSyncDir.trim() : '',
        activeRoot: resolveDriveRoot(preferences),
        detectedDirs: detectGoogleDriveDirs(),
    };
}

function atomicWrite(filePath, content) {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
        fs.writeFileSync(temporary, content, { encoding: 'utf8', mode: 0o600 });
        fs.renameSync(temporary, filePath);
    } catch (error) {
        try {
            if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
        } catch {
            // ignore cleanup failure
        }
        throw error;
    }
}

function pad2(value) {
    return String(value).padStart(2, '0');
}

function formatSessionRelDir(sessionData) {
    const ts = Number(sessionData.createdAt || sessionData.sessionId);
    const date = Number.isFinite(ts) && ts > 0 ? new Date(ts) : new Date();
    const year = String(date.getFullYear());
    const month = `${year}-${pad2(date.getMonth() + 1)}`;
    const stamp = `${month}-${pad2(date.getDate())}_${pad2(date.getHours())}-${pad2(date.getMinutes())}`;
    return path.join('sessions', year, month, `${stamp}_${sessionData.sessionId}`);
}

function formatTime(value) {
    const ts = Number(value);
    if (!Number.isFinite(ts) || ts <= 0) return '';
    const date = new Date(ts);
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function buildIndexEntry(sessionData, relDir) {
    return {
        sessionId: sessionData.sessionId,
        createdAt: sessionData.createdAt || Number(sessionData.sessionId) || null,
        lastUpdated: sessionData.lastUpdated || null,
        profile: sessionData.profile || null,
        messageCount: Array.isArray(sessionData.conversationHistory) ? sessionData.conversationHistory.length : 0,
        screenAnalysisCount: Array.isArray(sessionData.screenAnalysisHistory) ? sessionData.screenAnalysisHistory.length : 0,
        hasAnalysis: Boolean(sessionData.analysis?.summary),
        relPath: relDir,
    };
}

function renderSessionMarkdown(sessionData) {
    const lines = [
        `# Session ${sessionData.sessionId}`,
        '',
        `- Created: ${formatTime(sessionData.createdAt)}`,
        `- Updated: ${formatTime(sessionData.lastUpdated)}`,
        `- Profile: ${sessionData.profile || 'default'}`,
    ];

    if (sessionData.customPrompt && String(sessionData.customPrompt).trim()) {
        lines.push('', '## Context / Custom Prompt', '', String(sessionData.customPrompt).trim());
    }

    if (sessionData.analysis?.summary) {
        lines.push('', '## Summary', '', String(sessionData.analysis.summary).trim());
    }

    const qa = Array.isArray(sessionData.qaHistory) ? sessionData.qaHistory : [];
    if (qa.length) {
        lines.push('', '## Follow-up Q&A');
        for (const item of qa) {
            const q = item.question || item.prompt || '';
            const a = item.answer || item.response || '';
            lines.push('', `### Q: ${q}`.trim());
            if (item.timestamp) lines.push(`_${formatTime(item.timestamp)}_`);
            if (a) lines.push('', String(a).trim());
        }
    }

    const turns = Array.isArray(sessionData.conversationHistory) ? sessionData.conversationHistory : [];
    if (turns.length) {
        lines.push('', '## Transcript & AI Responses');
        for (const turn of turns) {
            const meta = [formatTime(turn.timestamp), turn.speaker].filter(Boolean).join(' · ');
            lines.push('', meta ? `### ${meta}` : '### Turn');
            if (turn.transcription) lines.push('', `**Transcript:** ${String(turn.transcription).trim()}`);
            if (turn.ai_response) lines.push('', `**AI:** ${String(turn.ai_response).trim()}`);
        }
    }

    const screens = Array.isArray(sessionData.screenAnalysisHistory) ? sessionData.screenAnalysisHistory : [];
    if (screens.length) {
        lines.push('', '## Screen Analysis');
        for (const item of screens) {
            lines.push('', `### ${formatTime(item.timestamp) || 'Screen'}`.trim());
            if (item.prompt) lines.push('', `**Prompt:** ${String(item.prompt).trim()}`);
            if (item.response) lines.push('', String(item.response).trim());
        }
    }

    return `${lines.join('\n')}\n`;
}

function updateIndex(root, entriesToMerge, replaceAll = false) {
    const indexPath = path.join(root, 'index.json');
    const byId = new Map();
    if (!replaceAll && fs.existsSync(indexPath)) {
        try {
            const existing = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
            for (const item of existing.sessions || []) {
                if (item && item.sessionId) byId.set(String(item.sessionId), item);
            }
        } catch {
            // rebuild from merged entries if existing index is unreadable
        }
    }
    for (const entry of entriesToMerge) {
        byId.set(String(entry.sessionId), entry);
    }
    const sessions = Array.from(byId.values()).sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    atomicWrite(indexPath, JSON.stringify({ updatedAt: new Date().toISOString(), count: sessions.length, sessions }, null, 2));
    return sessions.length;
}

function writeSessionFiles(root, sessionData) {
    const relDir = formatSessionRelDir(sessionData);
    const targetDir = path.join(root, relDir);
    atomicWrite(path.join(targetDir, 'session.json'), JSON.stringify(sessionData, null, 2));
    atomicWrite(path.join(targetDir, 'summary.md'), renderSessionMarkdown(sessionData));
    return buildIndexEntry(sessionData, relDir);
}

function syncSession(sessionData, preferences = {}) {
    if (!sessionData || typeof sessionData.sessionId !== 'string' || !SESSION_ID_RE.test(sessionData.sessionId)) {
        return { synced: false, reason: 'invalid_session_id' };
    }
    const root = resolveDriveRoot(preferences);
    if (!root) return { synced: false, reason: 'drive_unavailable_or_disabled' };
    try {
        const entry = writeSessionFiles(root, sessionData);
        updateIndex(root, [entry], false);
        return { synced: true, root, relPath: entry.relPath };
    } catch (error) {
        console.warn('Google Drive session sync failed:', error.message);
        return { synced: false, reason: error.message };
    }
}

function syncContext(preferences = {}) {
    const root = resolveDriveRoot(preferences);
    if (!root) return { synced: false, reason: 'drive_unavailable_or_disabled' };
    try {
        const payload = {
            updatedAt: new Date().toISOString(),
            selectedProfile: preferences.selectedProfile || 'interview',
            selectedLanguage: preferences.selectedLanguage || 'en-US',
            customPrompt: preferences.customPrompt || '',
        };
        if (preferences.selectedContextTemplate) payload.selectedContextTemplate = preferences.selectedContextTemplate;
        if (Array.isArray(preferences.customContextTemplates) && preferences.customContextTemplates.length > 0) {
            payload.customContextTemplates = preferences.customContextTemplates;
        }
        const targetPath = path.join(root, 'context', 'preferences.json');
        atomicWrite(targetPath, JSON.stringify(payload, null, 2));
        return { synced: true, root, path: targetPath };
    } catch (error) {
        console.warn('Google Drive context sync failed:', error.message);
        return { synced: false, reason: error.message };
    }
}

function syncAll(sessions, preferences = {}) {
    const root = resolveDriveRoot(preferences);
    if (!root) return { synced: false, reason: 'drive_unavailable_or_disabled' };
    const entries = [];
    for (const sessionData of sessions) {
        if (!sessionData || typeof sessionData.sessionId !== 'string' || !SESSION_ID_RE.test(sessionData.sessionId)) continue;
        entries.push(writeSessionFiles(root, sessionData));
    }
    const count = updateIndex(root, entries, true);
    const contextResult = syncContext(preferences);
    return { synced: true, root, sessionCount: count, contextSynced: contextResult.synced };
}

function shouldSyncContextKey(key) {
    return CONTEXT_KEYS.has(key);
}

module.exports = {
    DRIVE_FOLDER_NAME,
    detectGoogleDriveDirs,
    resolveDriveRoot,
    getDriveSyncStatus,
    formatSessionRelDir,
    renderSessionMarkdown,
    syncSession,
    syncContext,
    syncAll,
    shouldSyncContextKey,
};
