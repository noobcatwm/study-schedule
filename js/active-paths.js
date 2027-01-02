function getActiveLearningPaths() {
    const active = [];
    const store = getBuiltinPathMetaStore();
    const paths = store.paths || {};
    const hasValue = obj => !!(obj && typeof obj === 'object' && Object.keys(obj).some(k => obj[k]));
    const entryHasActivity = entry => {
        if (!entry || typeof entry !== 'object') return false;
        return hasValue(entry.started) || hasValue(entry.stages) || hasValue(entry.completed)
            || hasValue(entry.added) || !!entry.lastStudy;
    };
    const mixedStore = (typeof getBuiltinMixedStore === 'function') ? getBuiltinMixedStore() : null;
    const add = (pathKey, title, open, extraActive) => {
        if (!entryHasActivity(paths[pathKey]) && !extraActive) return;
        active.push({ title, open });
    };
    (BUILTIN_VOCAB_LEVELS || []).forEach(meta => add(builtinPathMetaKeyForLevel(meta), meta.name, () => enterBuiltinLevel(meta.level)));
    (builtinBrowserLanguageGroups() || []).forEach(lang => {
        const mixedState = mixedStore && mixedStore.langs ? mixedStore.langs[lang.key] : null;
        const hasUnits = !!(mixedState && Array.isArray(mixedState.units) && mixedState.units.length > 0);
        add(builtinPathMetaKeyForMixed(lang.key), lang.name + '混成', () => enterBuiltinMixed(lang.key), hasUnits);
    });
    (vocabBanks || []).forEach(group => {
        if (!group || group.builtin || !group.units || !group.units.length) return;
        const gid = String(group.groupId || '');
        if (!gid || gid.startsWith('builtin_')) return;
        const hasWords = group.units.some(unit => unit && (unit.words || []).length > 0);
        add(builtinPathMetaKeyForCustom(group.groupId), group.groupName || '自訂路徑', () => enterCustomPath(group.groupId), hasWords);
    });
    return active.sort((a, b) => a.title.localeCompare(b.title, 'zh-Hant'));
}
function openActivePathsModal() {
    let modal = document.getElementById('active-paths-modal');
    if (!modal) {
        modal = document.createElement('div'); modal.id = 'active-paths-modal'; modal.className = 'modal-overlay';
        modal.innerHTML = '<div class="modal-content active-paths-content"><div class="modal-header"><div class="modal-title">進行中的路徑</div><button type="button" class="close-btn" onclick="closeModal(\'active-paths-modal\')" aria-label="關閉">' + iconSvg('x') + '</button></div><div id="active-paths-list"></div></div>';
        document.body.appendChild(modal);
    }
    const paths = getActiveLearningPaths();
    const count = document.getElementById('active-path-count');
    if (count) count.textContent = String(paths.length);
    modal._activePaths = paths;
    modal.querySelector('#active-paths-list').innerHTML = paths.length ? paths.map((p, i) => '<button type="button" class="active-path-link" onclick="openActivePathAt(' + i + ')"><span>' + escapeHtml(p.title) + '</span><span>›</span></button>').join('') : '<p class="active-path-empty">目前沒有進行中的路徑。</p>';
    openModal('active-paths-modal');
}
function openActivePathAt(index) {
    const modal = document.getElementById('active-paths-modal'); const path = modal && modal._activePaths && modal._activePaths[index];
    if (!path) return; closeModal('active-paths-modal'); path.open(); openModal('builtin-browser-modal');
}
