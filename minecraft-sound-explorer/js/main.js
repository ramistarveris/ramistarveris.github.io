'use strict';

(() => {
    const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
    // Mojang's own asset host sends no CORS headers, so the audio could not be processed from there.
    const MIRRORS = [
        (version) => `https://assets.mcasset.cloud/${version}/assets/minecraft/`,
        (version) => `https://cdn.jsdelivr.net/gh/InventivetalentDev/minecraft-assets@${version}/assets/minecraft/`
    ];
    const FALLBACK_VERSION = '26.4.1';
    const CACHE_LIMIT = 40;
    const CACHE_MAX_SECONDS = 20;

    const $ = (id) => document.getElementById(id);
    const el = Object.fromEntries([
        'search', 'category', 'status', 'retry', 'list', 'player', 'play', 'title', 'eventId', 'progress',
        'message', 'variantField', 'variant', 'pitch', 'pitchValue', 'volume', 'volumeValue', 'reset',
        'downloadOriginal', 'download'
    ].map((id) => [id, $(id)]));

    let baseUrl = '';
    let version = '';
    let sounds = [];
    let current = null;
    let audio = null;
    let playing = null;
    let playRequest = 0;
    const bufferCache = new Map();

    async function fetchOk(url) {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
        return response;
    }

    // ---- Sound index ----

    async function candidateVersions() {
        try {
            const manifest = await (await fetchOk(MANIFEST_URL)).json();
            const releases = manifest.versions.filter((item) => item.type === 'release').map((item) => item.id);
            // A mirror can lag behind a new release, so try a few.
            return [...new Set([...releases.slice(0, 3), FALLBACK_VERSION])];
        } catch {
            return [FALLBACK_VERSION];
        }
    }

    async function loadIndex() {
        for (const candidate of await candidateVersions()) {
            for (const mirror of MIRRORS) {
                const base = mirror(candidate);
                try {
                    const [index, lang] = await Promise.all([
                        fetchOk(`${base}sounds.json`).then((response) => response.json()),
                        fetchOk(`${base}lang/ja_jp.json`).then((response) => response.json()).catch(() => ({}))
                    ]);
                    baseUrl = base;
                    version = candidate;
                    return buildSounds(index, lang);
                } catch (error) {
                    console.warn(error);
                }
            }
        }
        throw new Error('No sound index available');
    }

    // sounds.json entries may point to another event; volume and pitch multiply along the way.
    function resolveVariants(index, id, volume = 1, pitch = 1, seen = new Set()) {
        if (seen.has(id)) return [];
        const path = new Set(seen).add(id);
        return (index[id]?.sounds || []).flatMap((entry) => {
            const sound = typeof entry === 'string' ? { name: entry } : entry;
            const name = sound.name.replace(/^minecraft:/, '');
            const nextVolume = volume * (sound.volume ?? 1);
            const nextPitch = pitch * (sound.pitch ?? 1);
            return sound.type === 'event'
                ? resolveVariants(index, name, nextVolume, nextPitch, path)
                : [{ name, volume: nextVolume, pitch: nextPitch }];
        });
    }

    function normalize(text) {
        return text.normalize('NFKC').toLowerCase()
            .replace(/[\u3041-\u3096]/g, (char) => String.fromCharCode(char.charCodeAt(0) + 0x60));
    }

    function buildSounds(index, lang) {
        return Object.keys(index).sort().map((id) => {
            const [category, subject = ''] = id.split('.');
            const variants = resolveVariants(index, id);
            const subtitle = lang[index[id].subtitle] || '';
            const kind = category === 'music_disc' ? 'jukebox_song' : category;
            const subjectName = lang[`${kind}.minecraft.${subject}`] || '';
            const spaced = id.replace(/[._]/g, ' ');
            return {
                id,
                category,
                variants,
                title: subtitle || subjectName || id,
                haystack: normalize([id, spaced, subtitle, subjectName, ...variants.map((item) => item.name)].join('\n'))
            };
        }).filter((sound) => sound.variants.length > 0);
    }

    // ---- List ----

    function createRow(sound) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'sound';
        row.dataset.id = sound.id;
        const title = document.createElement('span');
        title.textContent = sound.title;
        row.append(title);
        const id = document.createElement('span');
        id.className = 'mono';
        id.textContent = sound.variants.length > 1 ? `${sound.id}（${sound.variants.length}種類）` : sound.id;
        row.append(id);
        row.addEventListener('click', () => {
            select(sound);
            play();
        });
        sound.row = row;
        return row;
    }

    function renderList() {
        const terms = normalize(el.search.value).split(/\s+/).filter(Boolean);
        const matches = sounds.filter((sound) =>
            (!el.category.value || sound.category === el.category.value) &&
            terms.every((term) => sound.haystack.includes(term)));
        el.list.replaceChildren(...matches.map((sound) => sound.row));
        el.list.scrollTop = 0;
        el.status.textContent = matches.length
            ? `${matches.length}件（Java Edition ${version}）`
            : '見つかりませんでした';
    }

    function select(sound) {
        if (current === sound) return;
        stop();
        current?.row.removeAttribute('aria-current');
        current = sound;
        sound.row.setAttribute('aria-current', 'true');
        el.title.textContent = sound.title;
        el.eventId.textContent = sound.id;
        el.variant.replaceChildren(...sound.variants.map((item, i) => new Option(`${i + 1}: ${item.name}`, i)));
        el.variantField.hidden = sound.variants.length < 2;
        el.player.hidden = false;
        setMessage('');
    }

    // ---- Audio ----

    const variant = () => current.variants[Number(el.variant.value)];
    const settings = (item) => ({
        rate: Number(el.pitch.value) * item.pitch,
        gain: Number(el.volume.value) / 100 * item.volume
    });
    const oggUrl = (item) => `${baseUrl}sounds/${item.name}.ogg`;

    function setMessage(text, isError = false) {
        el.message.textContent = text;
        el.message.classList.toggle('is-error', isError);
    }

    function audioContext() {
        audio ||= new AudioContext();
        if (audio.state !== 'running') audio.resume();
        return audio;
    }

    async function loadBuffer(item) {
        const cached = bufferCache.get(item.name);
        if (cached) return cached;
        const data = await (await fetchOk(oggUrl(item))).arrayBuffer();
        const buffer = await audioContext().decodeAudioData(data);
        // Music tracks take 100 MB or more once decoded, so only keep short sounds.
        if (buffer.duration <= CACHE_MAX_SECONDS) {
            bufferCache.set(item.name, buffer);
            if (bufferCache.size > CACHE_LIMIT) bufferCache.delete(bufferCache.keys().next().value);
        }
        return buffer;
    }

    function stop() {
        playRequest += 1;
        if (playing) {
            playing.source.onended = null;
            playing.source.stop();
            playing = null;
        }
        el.play.classList.remove('is-playing');
        el.play.setAttribute('aria-label', '再生');
        el.progress.style.transform = 'scaleX(0)';
    }

    async function play() {
        stop();
        const request = playRequest;
        const item = variant();
        const context = audioContext();
        setMessage('読み込み中…');
        let buffer;
        try {
            buffer = playingBuffer?.name === item.name ? playingBuffer.buffer : await loadBuffer(item);
        } catch (error) {
            console.error(error);
            if (request === playRequest) setMessage('音声を読み込めませんでした。', true);
            return;
        }
        if (request !== playRequest) return;
        playingBuffer = { name: item.name, buffer };
        setMessage('');

        const { rate, gain } = settings(item);
        const source = new AudioBufferSourceNode(context, { buffer, playbackRate: rate });
        const gainNode = new GainNode(context, { gain });
        source.connect(gainNode).connect(context.destination);
        source.onended = stop;
        source.start();
        playing = { source, gainNode, item, position: 0, rate, time: context.currentTime };
        el.play.classList.add('is-playing');
        el.play.setAttribute('aria-label', '停止');
        requestAnimationFrame(updateProgress);
    }

    let playingBuffer = null;

    function advance() {
        const now = audio.currentTime;
        playing.position += (now - playing.time) * playing.rate;
        playing.time = now;
    }

    function updateProgress() {
        if (!playing) return;
        advance();
        const ratio = Math.min(1, playing.position / playing.source.buffer.duration);
        el.progress.style.transform = `scaleX(${ratio})`;
        requestAnimationFrame(updateProgress);
    }

    function applySettings() {
        el.pitchValue.textContent = Number(el.pitch.value).toFixed(2);
        el.volumeValue.textContent = `${el.volume.value}%`;
        if (!playing) return;
        const { rate, gain } = settings(playing.item);
        advance();
        playing.rate = rate;
        playing.source.playbackRate.value = rate;
        playing.gainNode.gain.value = gain;
    }

    // ---- Download ----

    function encodeWav(buffer) {
        const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
        const dataSize = buffer.length * channels.length * 2;
        const view = new DataView(new ArrayBuffer(44 + dataSize));
        const text = (offset, value) => [...value].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));
        text(0, 'RIFF');
        view.setUint32(4, 36 + dataSize, true);
        text(8, 'WAVEfmt ');
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true);
        view.setUint16(22, channels.length, true);
        view.setUint32(24, buffer.sampleRate, true);
        view.setUint32(28, buffer.sampleRate * channels.length * 2, true);
        view.setUint16(32, channels.length * 2, true);
        view.setUint16(34, 16, true);
        text(36, 'data');
        view.setUint32(40, dataSize, true);
        let offset = 44;
        for (let i = 0; i < buffer.length; i += 1) {
            for (const channel of channels) {
                const sample = Math.max(-1, Math.min(1, channel[i]));
                view.setInt16(offset, Math.round(sample * 32767), true);
                offset += 2;
            }
        }
        return new Blob([view], { type: 'audio/wav' });
    }

    async function renderWav(item, { rate, gain }) {
        const buffer = playingBuffer?.name === item.name ? playingBuffer.buffer : await loadBuffer(item);
        const length = Math.max(1, Math.ceil(buffer.length / rate));
        const offline = new OfflineAudioContext(buffer.numberOfChannels, length, buffer.sampleRate);
        const source = new AudioBufferSourceNode(offline, { buffer, playbackRate: rate });
        source.connect(new GainNode(offline, { gain })).connect(offline.destination);
        source.start();
        return encodeWav(await offline.startRendering());
    }

    function saveBlob(blob, name) {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    }

    async function save(button, createBlob, suffix) {
        const item = variant();
        const name = `${current.id}_${item.name.split('/').pop()}${suffix}`;
        button.disabled = true;
        setMessage('保存の準備中…');
        try {
            saveBlob(await createBlob(item), name);
            setMessage('');
        } catch (error) {
            console.error(error);
            setMessage('保存できませんでした。', true);
        } finally {
            button.disabled = false;
        }
    }

    // ---- Events ----

    el.search.addEventListener('input', renderList);
    el.category.addEventListener('change', renderList);
    el.play.addEventListener('click', () => (playing ? stop() : play()));
    el.variant.addEventListener('change', play);

    for (const input of [el.pitch, el.volume]) {
        input.addEventListener('input', applySettings);
        // Most sounds end before the slider is released, so replay to let the change be heard.
        input.addEventListener('change', () => { if (!playing) play(); });
    }

    el.reset.addEventListener('click', () => {
        el.pitch.value = 1;
        el.volume.value = 100;
        applySettings();
    });

    el.download.addEventListener('click', () => {
        const values = settings(variant());
        save(el.download, (item) => renderWav(item, values),
            `_pitch${Number(el.pitch.value).toFixed(2)}_vol${el.volume.value}.wav`);
    });

    el.downloadOriginal.addEventListener('click', () => {
        save(el.downloadOriginal, async (item) => (await fetchOk(oggUrl(item))).blob(), '.ogg');
    });

    async function init() {
        el.retry.hidden = true;
        el.status.textContent = '読み込み中…';
        try {
            sounds = await loadIndex();
        } catch (error) {
            console.error(error);
            el.status.textContent = 'サウンド一覧を読み込めませんでした。';
            el.retry.hidden = false;
            return;
        }
        sounds.forEach(createRow);
        const categories = [...new Set(sounds.map((sound) => sound.category))];
        el.category.replaceChildren(new Option('すべて', ''), ...categories.map((name) => new Option(name, name)));
        renderList();
    }

    el.retry.addEventListener('click', init);
    applySettings();
    init();
})();
