// 2D scrolling spectrogram: WebGL setup (shared history texture) + full-screen quad shader.

class Spectrogram2DMethods {
    initWebGL() {
        this.gl = this.canvas.getContext('webgl', { alpha: true, premultipliedAlpha: false });
        if (!this.gl) {
            console.error('WebGL not supported');
            return;
        }
        const gl = this.gl;

        // Set unpack alignment to 1 for 1-byte width texture uploads
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

        // Vertex Shader
        const vsSource = `
            attribute vec2 a_position;
            varying vec2 v_uv;
            void main() {
                v_uv = a_position * 0.5 + 0.5;
                gl_Position = vec4(a_position, 0, 1);
            }
        `;

        // Fragment Shader
        const fsSource = `
            // highp where available: texture y for the top bins needs ~1e-4 resolution
            #ifdef GL_FRAGMENT_PRECISION_HIGH
            precision highp float;
            #else
            precision mediump float;
            #endif
            uniform sampler2D u_texture;
            uniform float u_offset;
            uniform float u_min_freq_ratio;
            uniform float u_max_freq_ratio;
            uniform float u_threshold;
            uniform float u_visible_width;
            uniform float u_data_lo;       // data area in (direction-flipped) x: [lo, hi], newest at hi
            uniform float u_data_hi;
            uniform int u_scale_mode; // FREQ_SCALES id: 0 linear, 1 log, 2 mel, 3 bark, 4 ERB
            uniform float u_bin_hz;   // FFT bin width (Hz), for the warped scales
            uniform int u_colormap; // 0 = experimental, 1 = viridis, 2 = greyscale, 3 = reversed greyscale
            uniform int u_flip;    // 0 = scroll left (←), 1 = scroll right (→)
            uniform int u_layout;  // TIME_LAYOUTS id: 0 edge, 1 mirror, 2 centre head, 3 sunrise
            uniform float u_aspect; // canvas width / height (radial layout)
            uniform int u_radial_full;   // radial: 1 full circle, 0 upper half (sunrise)
            uniform float u_radial_cy;   // radial: centre height above the bottom (canvas heights)
            uniform float u_radial_R;    // radial: outer radius (canvas heights)
            uniform int u_bg_mode; // 0 = dark, 1 = transparent, 2 = white
            uniform int u_soft_edge;      // 0 = hard, 1 = soft (only used when transparent)
            uniform float u_visible_seconds; // age of the data at the left edge
            uniform float u_persistence;
            uniform float u_ref_level;     // recent peak level the fade is measured against     // s for a full-scale level to fade to nothing
            uniform float u_boost_intensity; // flash brightness at cursor edge
            // Sweep (heart-monitor) mode: the screen holds u_sweep_cols columns;
            // slot j shows the column last written there (this pass or the one before)
            uniform int u_sweep;
            uniform float u_sweep_cols;
            uniform float u_newest_mod;    // (newest absolute column) mod u_sweep_cols
            uniform float u_newest_x;      // texture x of the newest column's centre
            uniform float u_tex_width;
            varying vec2 v_uv;

            ${FREQ_GLSL}
            ${COLORMAP_GLSL}

            void main() {
                vec3 backgroundColor = u_bg_mode == 2 ? vec3(1.0) : vec3(0.027, 0.027, 0.067);

                // Flip x-axis for right-scrolling direction
                float uvx = u_flip == 1 ? (1.0 - v_uv.x) : v_uv.x;

                // t: position on the time axis, 1 = now, 0 = oldest shown.
                // fy: frequency coordinate, 0 = bottom of the axis, 1 = top.
                float t;
                float fy = v_uv.y;
                bool outside;
                if (u_layout == 3) {
                    // Radial: now at the centre, history expands outward (mirrored
                    // left / right). Half (sunrise): upper half only, frequency is the
                    // elevation above the horizon (low at the sides, high at the zenith).
                    // Full: frequency is the angle from the bottom (low) to the top (high).
                    vec2 pr = vec2((v_uv.x - 0.5) * u_aspect, v_uv.y - u_radial_cy);
                    float r = length(pr);
                    float R = u_radial_R;
                    float r0 = R * ${RADIAL_INNER.toFixed(4)};
                    outside = r > R || r < max(r0, 1e-4) || (u_radial_full == 0 && pr.y < 0.0);
                    t = 1.0 - (r - r0) / (R - r0);
                    fy = u_radial_full == 1
                        ? atan(abs(pr.x), -pr.y) / 3.14159265
                        : atan(max(pr.y, 0.0), abs(pr.x)) / 1.57079633;
                } else if (u_layout == 1) {
                    // Mirror: now on the centre line, the same history on both sides
                    outside = uvx > u_data_hi || uvx < u_data_lo;
                    t = 1.0 - abs(uvx - 0.5) / (0.5 - u_data_lo);
                } else if (u_layout == 2) {
                    // Centre head: now on the centre line, history on one side only
                    outside = uvx > 0.5 || uvx < u_data_lo;
                    t = 1.0 - (0.5 - uvx) / (0.5 - u_data_lo);
                } else {
                    outside = uvx > u_data_hi || uvx < u_data_lo;
                    t = (uvx - u_data_lo) / (u_data_hi - u_data_lo);
                }

                // Outside the data area (e.g. behind the Hz labels): background
                if (outside) {
                    if (u_bg_mode == 1) gl_FragColor = vec4(0.0);
                    else gl_FragColor = vec4(backgroundColor, 1.0);
                    return;
                }

                float x;
                float age;
                if (u_sweep == 1) {
                    // columns back from the newest; wraps to the previous pass
                    float dc = u_newest_mod + 0.5 - t * u_sweep_cols;
                    if (dc < 0.0) dc += u_sweep_cols;
                    dc = max(dc, 0.5);
                    x = fract(u_newest_x - (dc - 0.5) / u_tex_width);
                    age = (dc - 0.5) / ${COLUMN_RATE.toFixed(1)};
                } else {
                    // X mapping: t = 1 newest (at the edge), t = 0 oldest
                    x = fract(u_offset + (t - 1.0) * u_visible_width);
                    age = (1.0 - t) * u_visible_seconds;
                }

                // Y mapping (Frequency Zoom) — shared helper
                float y = freqTexY(fy);

                float amp = texture2D(u_texture, vec2(x, y)).r;

                // Ageing: every component loses level at the same rate, so it
                // fades out by its own loudness (quiet first), not by a mask
                amp -= age / u_persistence * u_ref_level * (1.0 - u_threshold);

                vec3 color = getColor(fy, amp);

                // Spawn flash — brighten or darken at the newest data edge depending on colormap
                if (amp >= u_threshold) {
                    float distFromEdge = age * ${COLUMN_RATE.toFixed(1)} / u_sweep_cols * (u_data_hi - u_data_lo);
                    if (u_sweep == 0) distFromEdge = (1.0 - t) * (u_layout == 0 ? (u_data_hi - u_data_lo) : 0.5);
                    float boostFactor = u_boost_intensity * exp(-distFromEdge * 40.0);
                    if (u_colormap == 3) {
                        // Ink: deepen the ink by the same factor the other maps brighten by.
                        // (Scaling the colour itself toward black turned near-white noise
                        //  into dark blobs at the cursor.)
                        color = clamp(vec3(1.0) - (vec3(1.0) - color) * (1.0 + boostFactor), 0.0, 1.0);
                    } else {
                        color *= 1.0 + boostFactor;          // brighten for all others
                    }
                }

                // Only a thin feather at the very left edge of the window
                float fadeAlpha = u_sweep == 1 ? 1.0 : smoothstep(0.0, 0.03, t);

                if (u_bg_mode == 1 || (u_bg_mode == 0 && u_colormap == 3)) {
                    float dataAlpha = (u_soft_edge == 1 || u_colormap == 3)
                        ? smoothstep(u_threshold, u_threshold + 0.06, amp) * fadeAlpha
                        : step(u_threshold, amp) * fadeAlpha;
                    gl_FragColor = vec4(color, dataAlpha);
                } else {
                    color = mix(backgroundColor, color, fadeAlpha);
                    gl_FragColor = vec4(color, 1.0);
                }
            }
        `;

        // Compile Shaders
        const vs = this.createShader(gl, gl.VERTEX_SHADER, vsSource);
        const fs = this.createShader(gl, gl.FRAGMENT_SHADER, fsSource);
        this.program = gl.createProgram();
        gl.attachShader(this.program, vs);
        gl.attachShader(this.program, fs);
        gl.linkProgram(this.program);

        // Buffers — full-screen quad for the 2D view
        const positions = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
        const buffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);
        this.quadBuffer = buffer;

        const posLoc = gl.getAttribLocation(this.program, 'a_position');
        gl.enableVertexAttribArray(posLoc);
        gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

        // Texture
        this.texWidth = 2048;
        this.texHeight = HISTORY_TEX_HEIGHT; // Max supported bins
        this.texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this.texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, this.texWidth, this.texHeight, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, null);
        
        this.writeHead = 0;
        this._writeCount = 0;          // monotonic (never wraps) — index of the next column to write
        this._t0 = 0;                  // clock time (s) of column 0 (set in resetHistory)

        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        this.gl = gl;

        // 3D program + geometry (shares this.texture as the height source)
        this.initWebGL3D(gl);
    }

    /** 2D scrolling spectrogram — full-screen quad + fragment shader */
    renderWebGL2D(s) {
        const gl = this.gl;
        const p = this.program;

        gl.disable(gl.DEPTH_TEST);
        gl.useProgram(p);

        gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
        const posLoc = gl.getAttribLocation(p, 'a_position');
        gl.enableVertexAttribArray(posLoc);
        gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

        gl.uniform1i(gl.getUniformLocation(p, 'u_texture'), 0);
        gl.uniform1f(gl.getUniformLocation(p, 'u_offset'), s.offset);
        gl.uniform1f(gl.getUniformLocation(p, 'u_min_freq_ratio'), s.minRatio);
        gl.uniform1f(gl.getUniformLocation(p, 'u_max_freq_ratio'), s.maxRatio);
        gl.uniform1f(gl.getUniformLocation(p, 'u_threshold'), s.threshold);
        gl.uniform1f(gl.getUniformLocation(p, 'u_visible_width'), s.visibleWidthRatio);
        gl.uniform1f(gl.getUniformLocation(p, 'u_data_lo'), s.dataLo);
        gl.uniform1f(gl.getUniformLocation(p, 'u_data_hi'), s.dataHi);
        gl.uniform1i(gl.getUniformLocation(p, 'u_scale_mode'), s.scaleMode);
        gl.uniform1f(gl.getUniformLocation(p, 'u_bin_hz'), s.binHz);
        gl.uniform1i(gl.getUniformLocation(p, 'u_colormap'), s.colormapMode);
        gl.uniform1i(gl.getUniformLocation(p, 'u_flip'), (s.flip ?? this.settings.scrollDirection === 'right') ? 1 : 0);
        gl.uniform1i(gl.getUniformLocation(p, 'u_layout'), s.layout || 0);
        gl.uniform1f(gl.getUniformLocation(p, 'u_aspect'), s.aspect || 1);
        const rg = s.radial || radialGeom(s.aspect || 1, 'half');
        gl.uniform1i(gl.getUniformLocation(p, 'u_radial_full'), rg.full ? 1 : 0);
        gl.uniform1f(gl.getUniformLocation(p, 'u_radial_cy'), rg.cy);
        gl.uniform1f(gl.getUniformLocation(p, 'u_radial_R'), rg.R);
        gl.uniform1i(gl.getUniformLocation(p, 'u_sweep'), s.sweep ? 1 : 0);
        gl.uniform1f(gl.getUniformLocation(p, 'u_sweep_cols'), s.sweepCols || 1);
        gl.uniform1f(gl.getUniformLocation(p, 'u_newest_mod'), s.newestMod || 0);
        gl.uniform1f(gl.getUniformLocation(p, 'u_newest_x'), (s.newestCol + 0.5) / this.texWidth);
        gl.uniform1f(gl.getUniformLocation(p, 'u_tex_width'), this.texWidth);
        const bgMode = { dark: 0, transparent: 1, white: 2 }[this.settings.backgroundStyle] ?? 0;
        gl.uniform1i(gl.getUniformLocation(p, 'u_bg_mode'), bgMode);
        gl.uniform1i(gl.getUniformLocation(p, 'u_soft_edge'), this.settings.softEdge ? 1 : 0);
        gl.uniform1f(gl.getUniformLocation(p, 'u_visible_seconds'), s.visibleSeconds);
        gl.uniform1f(gl.getUniformLocation(p, 'u_persistence'), s.persistence);
        gl.uniform1f(gl.getUniformLocation(p, 'u_ref_level'), s.refLevel);
        gl.uniform1f(gl.getUniformLocation(p, 'u_boost_intensity'), s.boost ?? this.settings.boostIntensity);

        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
}

mixin(SeeingSound, Spectrogram2DMethods);
