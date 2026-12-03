/**
 * SeeingSound core: app state, audio lifecycle and the per-frame loop.
 *
 * Feature-specific methods (renderers, UI, presets) live in their own files and
 * are attached to SeeingSound.prototype with mixin() — each of those files
 * defines a plain class of methods and calls mixin(SeeingSound, ThatClass).
 */

function mixin(target, source) {
    for (const name of Object.getOwnPropertyNames(source.prototype)) {
        if (name === 'constructor') continue;
        if (Object.prototype.hasOwnProperty.call(target.prototype, name)) {
            throw new Error(`mixin: SeeingSound.${name} is already defined`);
        }
        Object.defineProperty(target.prototype, name,
            Object.getOwnPropertyDescriptor(source.prototype, name));
    }
}

// Main application class
class SeeingSound {
    /**
     * @param {object} [opts]
     * @param {'researcher'|'simple'} [opts.ui] which control shell drives the
     *   engine: the full workbench (index.html) or the simple demo page
     *   (simple.html). The engine itself (audio, analysis, renderers) is the
     *   same; only the controls and how they show the settings differ.
     */
    constructor(opts = {}) {
        this.ui = opts.ui === 'simple' ? 'simple' : 'researcher';
        this.isRunning = false;
        this.audioContext = null;
        this.analyser = null;
        this.microphone = null;
        this.canvas = document.getElementById('spectrogramCanvas');
        
        // Visualization settings
        this.settings = {
            windowMs: WINDOW_MS_DEFAULT, // stage A: STFT window length (audio/stft.js); FFT size follows
            windowType: 'blackman',      // 'blackman' | 'hann' | 'gauss'
            minDb: -100,   // analyser level range: below → 0, above → 255 (clipped)
            maxDb: -30,
            // The vertical frequency axis, shared by every layer that puts
            // frequency on it (the spectrogram, and Feature Marks' f₀)
            minFreq: 50,
            maxFreq: 4000,
            noiseThreshold: 0,
            scrollSpeed: 'medium',
            scrollDirection: 'left',
            // Where "now" sits on the canvas (all mappings):
            //   'edge'   newest at one side edge, history scrolls across (classic)
            //   'mirror' newest on the vertical centre line, history flows out to both sides
            //   'head'   newest on the centre line, history flows to one side only
            //   'radial' "Sunrise": newest at a point in the centre, history rises outward
            //            over the upper half; frequency / pitch is the elevation angle
            //            (low on the horizon at both sides, high at the zenith)
            timeLayout: 'mirror',
            radialShape: 'half',   // radial layout: 'half' (sunrise, horizon near the bottom) | 'full' (circle)
            sampleRate: 44100, // Will be updated with actual sample rate
            analysis: 'stft', // stage A: REPRESENTATIONS id (analysis/representations.js)
            scale: 'log',    // shared vertical axis: FREQ_SCALES id — 'linear' | 'log' | 'mel' | 'bark' | 'erb'
            levelMode: 'db',  // stage C: 'db' (power and linear compression are planned)
            colormap: 'viridis', // 'experimental' or 'viridis'
            backgroundStyle: 'dark', // 'dark' | 'transparent'
            softEdge: true,
            trailLength: 0.5,    // persistence, see persistenceSeconds() (0.5 = 2 s)
            smoothingMs: 10,     // spectral smoothing time constant (≈ the old 0.2 per frame at 60 Hz)
            boostIntensity: 2.5, // flash brightness at cursor edge (0 = off)
            mapping: 'pitch',   // 'spec2d' | 'spec3d' | 'pitch'
            spec3dStyle: 'surface', // 'surface' | 'wireframe'
            spec3dCamera: 'front',  // see CAMERA_PRESETS_3D
            spec3dFade: 'distance', // 'distance' (fade the far end) | 'persistence' (shared level ageing)
            spec3dLighting: false,  // shading on the surface style
            // Pitch contour × k (see render/pitchContour.js)
            pitchStyle: 'ribbon',   // 'line' | 'ribbon' | 'plume' | 'flight' (comet styles)
            pitchTimeMode: 'scroll', // 'scroll' | 'sweep' (heart-monitor: fixed screen, wrapping write position)
            pitchSweepS: 4,          // sweep: seconds across the screen
            pitchK: 1.0,
            pitchRef: 'moving',     // 'moving' (moving average) | 'utterance' (utterance mean)
            pitchRefMs: 300,        // moving-average time constant
            pitchScale: 'log',      // (unused since the vertical axis is shared; kept for old presets)
            pitchMin: 70,           // f₀ search range (YIN), Hz — Analyse
            pitchMax: 1000,
            pitchShowRaw: true,     // raw f0 as a dotted line
            pitchUnderlay: true,    // dimmed spectrogram of the same range underneath
            pitchColor: '#FF6A3D',
            pitchVoicingDb: -55,    // pitch tracking: level gate (dBFS)
            pitchThreshold: 0.15,   // pitch tracking: YIN threshold
            pitchLoudRangeDb: 40,   // Feature Marks size/heat: 0 at the voicing level … 1 this many dB above
            viewMode: '2d',      // derived from mapping + spec3dStyle (used by the renderers)
            heightScale3d: 0.6   // vertical exaggeration for the 3D surface
        };

        // Active preset tracking for fullscreen switcher
        this._activePresetName = null;

        // 3D orbit camera + reusable matrices
        this._cam = { az: Math.PI / 2, el: 1.0, dist: 3.1, target: [-0.15, 0.0, 0] }; // = CAMERA_PRESETS_3D.front
        this._proj = new Float32Array(16);
        this._view = new Float32Array(16);
        this._mvp = new Float32Array(16);
        this._webgl3dOK = true;   // set false if vertex texture fetch is unsupported
        this._dragging = false;
        this._lastPointer = { x: 0, y: 0 };

        // Buffers for audio data
        this.frequencyData = null;
        
        // Rendering variables
        this.requestId = null;
        
        // Canvas sizing
        this.canvasWidth = 0;
        this.canvasHeight = 0;
        
        const researcher = this.ui === 'researcher';

        // Initialize event listeners (researcher panel)
        if (researcher) this.initEventListeners();

        // Initialize WebGL
        this.initWebGL();
        
        // Set up the canvas for high DPI displays
        this.setupHighDpiCanvas();

        if (researcher) this.initResearcherUI();
        else this.initSimpleUI();   // ui/simple.js

        // Start ambient animations
        this.startAmbientAnimations();
    }

    /** The full workbench panel (index.html). */
    initResearcherUI() {
        // Set up segmented controls
        this.setupSegmentedControls();
        
        // Set up advanced range sliders
        this.setupRangeSliders();
        
        // Initial UI update
        this.updateUI();

        // Restore participant ID and render saved custom presets from localStorage
        this._renderCustomPresets();

        // Rail + panel layout, stage resizing, status strip
        this.initLayout();

        // Settings handed over from the simple page (#settings=…)
        const handed = readSettingsHandoff();
        if (handed) this._applySettingsToUI(handed);
    }

    /**
     * Start / stop state on whatever controls the page has. Each shell
     * listens for the 'seeingsound:running' event; the researcher top-bar
     * button is updated here directly (the stage copy follows it).
     */
    _setRunningUI(on) {
        const btn = document.getElementById('startButton');
        if (btn) btn.classList.toggle('active', on);
        const txt = document.querySelector('#startButton .btn-text');
        if (txt) txt.textContent = on ? 'Stop Listening' : 'Start Listening';
        const container = document.querySelector('.spectrogram-container');
        if (container) container.classList.toggle('listening', on);
        document.dispatchEvent(new CustomEvent('seeingsound:running', { detail: { running: on } }));
    }

    /**
     * Start audio capture and visualization
     */
    async start() {
        try {
            // Create audio context first - this must happen in response to a user gesture
            this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
            this.settings.sampleRate = this.audioContext.sampleRate;
            this.updateFrequencyScale();   // bin width is known now (bottom of a log axis)
            
            // Request microphone access
            const stream = await navigator.mediaDevices.getUserMedia({ 
                audio: {
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true
                } 
            });
            
            // Analyser node: only a tap for raw samples now. The spectrum is our
            // own STFT (audio/stft.js), which frees window length from FFT size.
            this.analyser = this.audioContext.createAnalyser();
            this.analyser.fftSize = STFT_TAP_SIZE;
            this._tap = new Float32Array(STFT_TAP_SIZE);   // newest samples, shared by STFT + pitch
            this._stft = new StftAnalyzer();
            this._lastRead = null;   // smoothing factor is derived per read
            this.frequencyData = null;   // set by the first STFT read
            
            // Connect microphone to analyser
            this.microphone = this.audioContext.createMediaStreamSource(stream);
            this.microphone.connect(this.analyser);
            
            // Resume audio context if it's suspended (needed for Chrome's autoplay policy)
            if (this.audioContext.state === 'suspended') {
                await this.audioContext.resume();
            }
            
            // Fresh history on the audio clock
            this.resetHistory();
            this.resetPitchHistory();

            // Start visualization loop
            this.isRunning = true;
            
            // Update UI
            this._setRunningUI(true);
            
            // Start the render loop
            this.render();
            
        } catch (error) {
            console.error('Error accessing microphone:', error);
            
            // Clean up any partially initialized audio components
            if (this.microphone) {
                this.microphone.disconnect();
                this.microphone = null;
            }
            
            if (this.audioContext) {
                this.audioContext.close().catch(e => console.error('Error closing audio context:', e));
                this.audioContext = null;
            }
            
            this.analyser = null;
            
            // Show more detailed error in UI
            let errorMessage = 'Unable to access the microphone. Please ensure microphone permissions are granted.';
            
            if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError') {
                errorMessage = 'Microphone access denied. Please allow microphone access in your browser settings.';
            } else if (error.name === 'NotFoundError' || error.name === 'DevicesNotFoundError') {
                errorMessage = 'No microphone detected. Please connect a microphone and try again.';
            } else if (error.name === 'NotReadableError' || error.name === 'TrackStartError') {
                errorMessage = 'Unable to read from microphone. The device might be in use by another application.';
            } else if (error.name === 'AbortError') {
                errorMessage = 'Microphone initialization was aborted. Please try again.';
            }
            
            this.showNotification(errorMessage, 'error');
            console.log('Detailed error info:', error.name, error.message);
        }
    }

    /**
     * Stop audio capture and visualization
     */
    stop() {
        if (this.isRunning) {
            // Stop the render loop
            if (this.requestId) {
                cancelAnimationFrame(this.requestId);
                this.requestId = null;
            }
            
            // Disconnect and close audio sources
            if (this.microphone) {
                this.microphone.disconnect();
                this.microphone = null;
            }
            
            if (this.audioContext) {
                this.audioContext.close().catch(e => console.error('Error closing audio context:', e));
                this.audioContext = null;
            }
            
            this.analyser = null;
            this.isRunning = false;
            
            // Update UI
            this._setRunningUI(false);
            
            // Restart ambient animations
            this.startAmbientAnimations();
        }
    }

    /**
     * Main render loop - gets audio data and draws spectrogram
     */
    render() {
        // Safety check
        if (!this.analyser || !this._tap || !this.isRunning) {
            console.warn('Cannot render: audio analyser not initialized or not running');
            return;
        }
        
        try {
            // Raw samples for this frame (STFT and pitch tracker both read this)
            this.analyser.getFloatTimeDomainData(this._tap);
            // Stage A: this frame's column (see analysis/representations.js)
            this._column = this.readRepresentation();
            this.trackClipping();
            
            // Render using WebGL
            this.renderWebGL();
            
            // Continue the render loop
            this.requestId = requestAnimationFrame(() => this.render());
        } catch (error) {
            console.error('Error in render loop:', error);
            // Attempt to recover by stopping and showing error
            this.stop();
            this.showNotification('Visualization error. Please try again.', 'error');
        }
    }

    renderWebGL() {
        const gl = this.gl;
        if (!gl || !this.program) return;

        // 1. Time base: columns are tied to the AUDIO clock, not to animation
        //    frames, so the time axis is the same on 60 Hz and 120 Hz screens
        //    and does not stretch when frames are dropped. One column per hop
        //    (COLUMN_RATE per second); a frame writes as many columns as are
        //    due — zero on fast screens, several after a hiccup (the current
        //    spectrum is repeated, which keeps the timing exact).
        gl.bindTexture(gl.TEXTURE_2D, this.texture);
        const bins = this._column.bins;
        const pos = (performance.now() / 1000 - this._t0) * COLUMN_RATE; // in columns, fractional
        let due = Math.floor(pos) + 1 - this._writeCount;
        if (due > this.texWidth) {                     // e.g. tab was hidden: skip ahead
            this._writeCount += due - this.texWidth;
            due = this.texWidth;
        }
        const pitchOn = this.settings.mapping === 'pitch';
        if (pitchOn && due > 0) this.trackPitchFrame();
        for (let k = 0; k < due; k++) {
            this.writeColumn(this._writeCount % this.texWidth, bins);
            if (pitchOn) this.writePitchColumn(this._writeCount);
            else if (this._pitch) this._pitch.lf[this._writeCount % this.texWidth] = NaN;
            this._writeCount++;
        }
        this.writeHead = this._writeCount % this.texWidth;

        // 2. Scroll position follows the same clock, with sub-column precision,
        //    so motion is smooth at any refresh rate. The cursor samples the
        //    centre of the column one hop back (both neighbours are written).
        let visualOffsetNorm = ((pos - 0.5) % this.texWidth) / this.texWidth;
        if (visualOffsetNorm < 0) visualOffsetNorm += 1;

        // 3. Shared uniform inputs (used by both the 2D and 3D draw paths)
        const nyquist = this.settings.sampleRate / 2;
        const heightScale = bins / this.texHeight;   // portion of the texture in use
        const scrollSpeed = SCROLL_SPEEDS[this.settings.scrollSpeed];
        const canvasWidth = this.canvas.width / window.devicePixelRatio;
        const canvasHeight = this.canvas.height / window.devicePixelRatio;
        const layout = TIME_LAYOUTS[this.settings.timeLayout] ? this.settings.timeLayout : 'edge';
        const layoutId = TIME_LAYOUTS[layout].id;
        // Newest data at the edge the scroll comes from; with leftward scroll
        // that is the right edge, so stop short of the Hz label column.
        const gutter = Math.min(this._labelGutterPx || 0, canvasWidth * 0.5);
        // A sweep writes left → right across the whole width, so it only exists in the edge layout
        const sweep = layout === 'edge' && this.settings.mapping === 'pitch' && this.settings.pitchTimeMode === 'sweep';
        // Direction only means something when history runs one way (edge, head)
        const flip = !sweep && (layout === 'edge' || layout === 'head') && this.settings.scrollDirection === 'right';
        let dataLo, dataHi, clipHi;
        if (layout === 'edge') {
            dataLo = flip ? gutter / canvasWidth : 0;            // in shader (flipped) coords
            clipHi = flip ? 1 : 1 - gutter / canvasWidth;
            // "now" sits EDGE_NOW_INSET of the width in from the edge (a sweep
            // still writes across the whole width)
            dataHi = sweep ? clipHi : Math.min(clipHi, 1 - EDGE_NOW_INSET);
        } else {
            // centred layouts keep the data symmetric about the centre line
            dataLo = gutter / canvasWidth;
            dataHi = 1 - gutter / canvasWidth;
            clipHi = dataHi;
        }
        // On-screen length (px) of the time axis, from "now" to the oldest data shown
        let timePx;
        if (layout === 'edge') timePx = (dataHi - dataLo) * canvasWidth;
        else if (layout === 'radial') timePx = radialOuter(canvasWidth / canvasHeight, this.settings.radialShape) * (1 - RADIAL_INNER) * canvasHeight;
        else timePx = (0.5 - dataLo) * canvasWidth;
        const dataPx = (dataHi - dataLo) * canvasWidth;
        // Stage B: the spectral axis (scale + span actually drawn)
        const axis = this.spectralAxis();
        const shared = {
            pos: pos,
            offset: visualOffsetNorm,
            minRatio: (axis.lo / nyquist) * heightScale,
            maxRatio: (axis.hi / nyquist) * heightScale,
            binHz: this._column.binHz,
            threshold: Math.max(this.settings.noiseThreshold / 100.0, MIN_THRESHOLD),
            // 2D: data spans [dataLo, dataHi] of the width; newest at dataHi
            dataLo: dataLo,
            dataHi: dataHi,
            visibleWidthRatio: (timePx / scrollSpeed) / this.texWidth,
            visibleSeconds: (timePx / scrollSpeed) / COLUMN_RATE,        // age at the oldest end
            layout: layoutId,
            aspect: canvasWidth / Math.max(1, canvasHeight),
            radial: radialGeom(canvasWidth / Math.max(1, canvasHeight), this.settings.radialShape),
            // 3D: unchanged history length in the edge layout; the centred
            // layouts show half of it per side, at the same density
            cols3d: Math.max(16, Math.min(GRID_COLS_MAX, Math.round(canvasWidth / (SCROLL_3D_FACTOR * scrollSpeed) / (layout === 'edge' ? 1 : 2)))),
            newestCol: ((this._writeCount - 1) % this.texWidth + this.texWidth) % this.texWidth,
            colFrac: Math.min(Math.max(pos - (this._writeCount - 1), 0), 0.999),
            persistence: persistenceSeconds(this.settings.trailLength),
            flip: flip,
            sweep: sweep,
            sweepCols: Math.max(2, Math.round(this.settings.pitchSweepS * COLUMN_RATE)),
            refLevel: Math.max(this._refLevel || 0, MIN_REF_LEVEL),
            scaleMode: freqScale(axis.scale).id,
            colormapMode: { experimental: 0, viridis: 1, greyscale: 2, reversed_greyscale: 3 }[this.settings.colormap] ?? 1,
        };

        // 4. Draw with the selected mapping
        if (this.settings.mapping === 'pitch') {
            // Comet styles: the head sits a little inside the data area so its
            // glow has room ahead of it; the time axis (and the spectrogram
            // underneath) end at the head. The overlay still clips to the full area.
            const st = this.settings.pitchStyle;
            // (only needed when "now" is right at the edge; with EDGE_NOW_INSET there is room ahead)
            const inset = layout === 'edge' && !sweep && (st === 'ribbon' || st === 'plume') && clipHi - dataHi < 0.05
                ? Math.min(Math.max(canvasWidth * 0.08, 72), 140, dataPx * 0.3) / canvasWidth : 0;
            shared.newestMod = ((this._writeCount - 1) % shared.sweepCols + shared.sweepCols) % shared.sweepCols;
            const pitchSh = { ...shared, clipLo: dataLo, clipHi: clipHi,
                dataHi: dataHi - inset };          // newest is at dataHi in shader coords either way
            if (layout === 'edge') {
                pitchSh.visibleWidthRatio = ((pitchSh.dataHi - pitchSh.dataLo) * canvasWidth / scrollSpeed) / this.texWidth;
                pitchSh.visibleSeconds = ((pitchSh.dataHi - pitchSh.dataLo) * canvasWidth / scrollSpeed) / COLUMN_RATE;
            }
            if (this.settings.pitchUnderlay && st !== 'flight') {
                // the 2D spectrogram on the shared vertical axis, no onset flash
                this.renderWebGL2D({ ...pitchSh, boost: 0 });
            } else {
                const bg = this.settings.backgroundStyle;
                if (bg === 'white') gl.clearColor(1, 1, 1, 1);
                else if (bg === 'transparent') gl.clearColor(0, 0, 0, 0);
                else gl.clearColor(0.027, 0.027, 0.067, 1);
                gl.clear(gl.COLOR_BUFFER_BIT);
            }
            this.drawPitchOverlay(pitchSh);
            this._overlayDirty = true;
        } else {
            if (this._overlayDirty) { this.clearOverlay(); this._overlayDirty = false; }
            if (this.settings.viewMode !== '2d' && this.program3d) this.renderWebGL3D(shared);
            else this.renderWebGL2D(shared);
        }
    }

    /** Upload one spectrum column into the history texture. */
    writeColumn(col, bins) {
        const gl = this.gl;
        const hop = 1 / COLUMN_RATE;
        const env = this._column.data;
        gl.texSubImage2D(gl.TEXTURE_2D, 0, col, 0, 1, bins, gl.LUMINANCE, gl.UNSIGNED_BYTE, env);

        // Reference level for ageing: the recent peak within the displayed
        // band (~0.5 s rise, ~3 s fall). Fading is measured against it, so
        // the loudest current sound lasts `persistence` seconds whatever the
        // input gain; a fixed full-scale reference made quiet voices vanish
        // within a few hundred ms, which looked like the image had stopped.
        const nyq = this.settings.sampleRate / 2;
        const i0 = Math.max(0, Math.floor(this.settings.minFreq / nyq * bins));
        const i1 = Math.min(bins, Math.ceil(this.settings.maxFreq / nyq * bins));
        let peak = 0;
        for (let i = i0; i < i1; i++) if (env[i] > peak) peak = env[i];
        const th = Math.max(this.settings.noiseThreshold / 100.0, MIN_THRESHOLD);
        const level = Math.max(0, (peak / 255 - th) / (1 - th));
        // Rise is smoothed too: an instant jump would make every older trace
        // fade faster all at once (visible "pumping")
        const r = this._refLevel == null ? level : this._refLevel;
        const tau = level > r ? PEAK_RISE_SECONDS : PEAK_RELEASE_SECONDS;
        this._refLevel = r + (1 - Math.exp(-hop / tau)) * (level - r);
    }

    /** Clear the history texture and restart the column clock (called on Start). */
    resetHistory() {
        const gl = this.gl;
        if (!gl || !this.texture) return;
        gl.bindTexture(gl.TEXTURE_2D, this.texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, this.texWidth, this.texHeight, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, null);
        this._t0 = performance.now() / 1000;
        this._writeCount = 0;
        this._refLevel = null;
        this.writeHead = 0;
    }

    createShader(gl, type, source) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
            console.error(gl.getShaderInfoLog(shader));
            return null;
        }
        return shader;
    }

    /** Push settings.minDb / maxDb to the analyser (order matters: min must stay < max). */
    applyDbRange() {
        const a = this.analyser;
        if (!a) return;
        const lo = this.settings.minDb, hi = this.settings.maxDb;
        if (lo >= a.maxDecibels) { a.maxDecibels = hi; a.minDecibels = lo; }
        else { a.minDecibels = lo; a.maxDecibels = hi; }
    }

    /**
     * Share of displayed bins sitting at 255 (i.e. louder than maxDb) over the
     * last ~0.5 s. Clipped bins all render as the same flat maximum colour.
     */
    trackClipping() {
        const d = this.frequencyData, nyq = this.settings.sampleRate / 2;
        const i0 = Math.max(0, Math.floor(this.settings.minFreq / nyq * d.length));
        const i1 = Math.min(d.length, Math.ceil(this.settings.maxFreq / nyq * d.length));
        let n = 0, active = 0;
        for (let i = i0; i < i1; i++) { if (d[i] === 255) n++; if (d[i] > 0) active++; }
        this._clipN = (this._clipN || 0) + n;
        this._clipActive = (this._clipActive || 0) + active;
        this._clipFrames = (this._clipFrames || 0) + 1;
        if (this._clipFrames >= 30) {
            const el = document.getElementById('clipReadout');
            if (el) {
                const pct = this._clipActive ? 100 * this._clipN / this._clipActive : 0;
                el.textContent = pct < 0.05 ? 'none' : `${pct.toFixed(1)}% of active bins`;
                el.classList.toggle('is-warn', pct >= 1);
            }
            this._clipN = this._clipActive = this._clipFrames = 0;
        }
    }

}
