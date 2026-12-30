'use strict';

// 全ページ共通のライト/ダーク切り替え。ちらつき防止のためCSSより先に読み込む。
(() => {
    const STORAGE_KEY = 'homepage-theme-v1';
    // ページごとに保存していた頃の設定。共通設定がまだない時だけ引き継ぐ。
    const LEGACY_KEYS = [
        'mc-color-lab-theme-v1',
        'video-cutter-theme-v1',
        'minecraft-sound-explorer-theme-v1',
        'pixel-art-resizer-theme-v1'
    ];
    const root = document.documentElement;

    function readPreference() {
        try {
            return [STORAGE_KEY, ...LEGACY_KEYS]
                .map((key) => localStorage.getItem(key))
                .find((value) => value === 'light' || value === 'dark') || 'dark';
        } catch {
            return 'dark';
        }
    }

    function updateButton() {
        const button = document.getElementById('themeToggle');
        if (!button) return;

        const toLight = root.dataset.theme === 'dark';
        const label = root.lang === 'ja'
            ? (toLight ? 'ライトモードに切り替え' : 'ダークモードに切り替え')
            : (toLight ? 'Switch to light mode' : 'Switch to dark mode');

        button.title = label;
        button.setAttribute('aria-label', label);
    }

    function applyTheme(theme) {
        root.dataset.theme = theme;

        const colorScheme = document.querySelector('meta[name="color-scheme"]');
        const themeColor = document.querySelector('meta[name="theme-color"]');
        if (colorScheme) colorScheme.content = theme;
        if (themeColor) themeColor.content = theme === 'light' ? '#f6f7f9' : '#101114';

        updateButton();
    }

    function bindToggle() {
        updateButton();
        document.getElementById('themeToggle')?.addEventListener('click', () => {
            const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
            applyTheme(next);
            try {
                localStorage.setItem(STORAGE_KEY, next);
            } catch {
                // 保存できなくても、このページ内では切り替わる。
            }
        });
    }

    applyTheme(readPreference());

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindToggle, { once: true });
    } else {
        bindToggle();
    }

    // 別タブでの変更と、「戻る」で復元されたページにも反映する。
    window.addEventListener('storage', (event) => {
        if (event.key === STORAGE_KEY || event.key === null) applyTheme(readPreference());
    });
    window.addEventListener('pageshow', (event) => {
        if (event.persisted) applyTheme(readPreference());
    });
})();
