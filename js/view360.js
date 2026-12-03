// Full-screen video: 360° (equirectangular, 2:1) drawn with WebGL so you can
// look around by dragging, or a normal flat video. The video's playback is
// steered so that it shows the spot on the route where you are.

const VS = `#version 300 es
in vec2 p; out vec2 v; void main() { v = p; gl_Position = vec4(p, 0.0, 1.0); }`;
const FS = `#version 300 es
precision highp float;
in vec2 v; out vec4 color;
uniform sampler2D tex; uniform float yaw, pitch, tanHalf, aspect; uniform mat3 level;
void main() {
  vec3 d = normalize(vec3(v.x * tanHalf * aspect, v.y * tanHalf, -1.0));
  float cp = cos(pitch), sp = sin(pitch);
  d = vec3(d.x, d.y * cp - d.z * sp, d.y * sp + d.z * cp);          // look up/down
  float cy = cos(yaw), sy = sin(yaw);
  d = vec3(d.x * cy - d.z * sy, d.y, d.x * sy + d.z * cy);          // look left/right
  d = level * d;                                                    // horizon correction (roll / tilt)
  float lon = atan(d.x, -d.z), lat = asin(clamp(d.y, -1.0, 1.0));
  vec2 uv = vec2(fract(lon / 6.2831853 + 0.5), 0.5 - lat / 3.1415927);
  color = texture(tex, uv);
}`;

export class VideoView {
  constructor(container) {
    this.box = container;
    this.video = document.createElement('video');
    Object.assign(this.video, { muted: true, playsInline: true, preload: 'auto' });
    this.video.className = 'flatvideo';
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'sphere';
    container.append(this.video, this.canvas);
    this.yaw = 0; this.pitch = -0.08; this.fov = 80;
    this.extraYaw = 0;                       // added turn (world-locked videos follow the road)
    this.roll = 0; this.tilt = 0; this.forwardYaw = 0;   // horizon correction, about the riding direction
    this.is360 = false;
    this.gl = null;
    this.ready = false;
    this.dirty = true;                       // a new video frame to upload
    const onVideoFrame = () => { this.dirty = true; this.video.requestVideoFrameCallback(onVideoFrame); };
    if ('requestVideoFrameCallback' in this.video) this.video.requestVideoFrameCallback(onVideoFrame);
    else this.noVfc = true;
    this.video.addEventListener('seeked', () => { this.dirty = true; });
    this.video.addEventListener('loadedmetadata', () => {
      const r = this.video.videoWidth / this.video.videoHeight;
      this.is360 = Math.abs(r - 2) < 0.06;
      this.box.dataset.kind = this.is360 ? '360' : 'flat';
      this.ready = true;
      this.onReady?.();
    });
    this.dragging = null;
    const c = this.canvas;
    c.addEventListener('pointerdown', e => { this.dragging = { x: e.clientX, y: e.clientY, yaw: this.yaw, pitch: this.pitch }; c.setPointerCapture(e.pointerId); });
    c.addEventListener('pointermove', e => {
      if (!this.dragging) return;
      const k = (this.fov * Math.PI / 180) / c.clientHeight;
      this.yaw = this.dragging.yaw - (e.clientX - this.dragging.x) * k;
      this.pitch = Math.max(-1.5, Math.min(1.5, this.dragging.pitch + (e.clientY - this.dragging.y) * k));
    });
    c.addEventListener('pointerup', () => { this.dragging = null; this.onViewChange?.(); });
    c.addEventListener('wheel', e => { e.preventDefault(); this.fov = Math.max(30, Math.min(120, this.fov * (e.deltaY > 0 ? 1.06 : 1 / 1.06))); this.onViewChange?.(); }, { passive: false });
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }
  load(url) {
    this.ready = false; this.dirty = true;
    this.video.src = url;
    this.video.load();
  }
  // forward: the yaw that looks along the road for this video (camera may face backwards)
  // lookUp: starting pitch (radians, + = up), e.g. for a camera mounted tilted down
  resetView(forward = 0, lookUp = -0.08) { this.yaw = forward; this.pitch = lookUp; this.fov = 80; this.onViewChange?.(); }
  // Rotation that levels the picture: roll about the riding direction, tilt
  // about the sideways axis (column-major mat3 for WebGL).
  levelMatrix() {
    const rot = (ax, a) => {
      const [x, y, z] = ax, c = Math.cos(a), s = Math.sin(a), t = 1 - c;
      return [[t * x * x + c, t * x * y - s * z, t * x * z + s * y],
        [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
        [t * x * z - s * y, t * y * z + s * x, t * z * z + c]];
    };
    const f = this.forwardYaw;
    const A = rot([Math.sin(f), 0, -Math.cos(f)], this.roll), B = rot([Math.cos(f), 0, Math.sin(f)], this.tilt);
    const mul = (P, Q) => [0, 1, 2].map(i => [0, 1, 2].map(j => P[i][0] * Q[0][j] + P[i][1] * Q[1][j] + P[i][2] * Q[2][j]));
    let M = mul(A, B);
    const g = this.gravityNow();
    if (g) {
      // the camera's gravity sensor: turn "down" in the picture to straight down
      const a = [0, -1, 0], c = a[0] * g[0] + a[1] * g[1] + a[2] * g[2];
      const v = [a[1] * g[2] - a[2] * g[1], a[2] * g[0] - a[0] * g[2], a[0] * g[1] - a[1] * g[0]];
      const s2 = v[0] ** 2 + v[1] ** 2 + v[2] ** 2;
      if (s2 > 1e-9) {
        const K = [[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]], K2 = mul(K, K), k = (1 - c) / s2;
        const G = [0, 1, 2].map(i => [0, 1, 2].map(j => (i === j ? 1 : 0) + K[i][j] + K2[i][j] * k));
        M = mul(G, M);
      }
    }
    return new Float32Array([M[0][0], M[1][0], M[2][0], M[0][1], M[1][1], M[2][1], M[0][2], M[1][2], M[2][2]]);
  }
  // Gravity direction in the picture's frame at the current video time, from
  // the GoPro MAX sensor (make_ride_video.py, meta.grav), smoothed over ±0.6 s.
  gravityNow() {
    const G = this.grav;
    if (!G || !G.xyz || this.autoLevel === false) return null;
    const t = this.video.currentTime || 0, n = G.xyz.length / 3, k0 = Math.round(t * G.hz);
    let x = 0, y = 0, z = 0, m = 0;
    for (let k = Math.max(0, k0 - 3); k <= Math.min(n - 1, k0 + 3); k++) {
      const gx = G.xyz[3 * k];
      if (gx == null) continue;
      x += gx; y += G.xyz[3 * k + 1]; z += G.xyz[3 * k + 2]; m++;
    }
    if (!m) return null;
    const v = [x, -y, -z], L = Math.hypot(...v) || 1;           // GoPro MAX axes -> picture axes
    return v.map(c => c / L);
  }
  initGl() {
    const gl = this.canvas.getContext('webgl2', { antialias: false, alpha: false });
    if (!gl) { this.glFailed = true; return; }
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog); gl.useProgram(prog);
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.u = Object.fromEntries(['yaw', 'pitch', 'tanHalf', 'aspect', 'level'].map(n => [n, gl.getUniformLocation(prog, n)]));
    this.gl = gl;
  }
  loop() {
    requestAnimationFrame(this.loop);
    this.onFrame?.();
    if (!this.ready || !this.is360) return;
    if (!this.gl && !this.glFailed) this.initGl();
    const gl = this.gl;
    if (!gl || this.video.readyState < 2) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(this.canvas.clientWidth * dpr), h = Math.round(this.canvas.clientHeight * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    gl.viewport(0, 0, w, h);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    if (this.dirty || this.noVfc) { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, this.video); this.dirty = false; }
    gl.uniform1f(this.u.yaw, this.yaw + this.extraYaw); gl.uniform1f(this.u.pitch, this.pitch);
    gl.uniform1f(this.u.tanHalf, Math.tan(this.fov * Math.PI / 360)); gl.uniform1f(this.u.aspect, w / h);
    gl.uniformMatrix3fv(this.u.level, false, this.levelMatrix());
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

// Keeps the video at the right second: small differences are absorbed by
// playing a little faster or slower, big ones (a red-light wait the original
// rider had, a new clip) by jumping.
export class VideoFollower {
  constructor(view) { this.view = view; this.rate = 1; this.state = 'idle'; }
  // target: video second where you are now; flow: video seconds per real second
  // at your current speed (0 = stopped). Call every animation frame.
  update(target, flow) {
    const v = this.view.video;
    if (!this.view.ready || target == null) { if (!v.paused) v.pause(); this.state = 'idle'; return; }
    if (Number.isNaN(target)) { if (!v.paused) v.pause(); this.state = 'gap'; return; }   // camera was off here
    const dur = v.duration || Infinity;
    if (target < 0 || target > dur) {
      if (!v.paused) v.pause();
      this.state = target < 0 ? 'before' : 'after';
      const edge = Math.max(0, Math.min(dur - 0.05, target));
      if (Math.abs(v.currentTime - edge) > 1 && !v.seeking) v.currentTime = edge;
      return;
    }
    this.state = 'on';
    const diff = target - v.currentTime;
    if (Math.abs(diff) > 2.5) {                       // jump (and stay paused if you're stopped)
      if (!v.seeking) v.currentTime = target;
      return;
    }
    // At motorcycle/cycling speed ratios a browser's minimum continuous
    // playback rate can overshoot. Show the frame at the route position.
    if (flow > 0 && flow < 0.1) {
      if (!v.paused) v.pause();
      if (Math.abs(diff) > 0.04 && !v.seeking) v.currentTime = target;
      this.state = 'on'; return;
    }
    if (flow <= 0) { if (!v.paused) v.pause(); return; }
    let rate = Math.max(0.1, Math.min(4, flow + diff * 0.6));
    if (Math.abs(rate - this.rate) / this.rate > 0.03) { v.playbackRate = rate; this.rate = rate; }
    if (v.paused) v.play().catch(() => {});
  }
}
