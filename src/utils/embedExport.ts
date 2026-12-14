import { sanitizeClientSdfCode, sanitizeSurfaceHtml, type SceneParams } from '../types/scene';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildSandboxedSurfaceDoc(
  title: string,
  surfaceHtml: string,
  options?: { whiteLabel?: boolean }
): string {
  const safeHtml = sanitizeSurfaceHtml(surfaceHtml) ?? '<main style="padding:32px;font-family:system-ui">Surface unavailable</main>';
  const safeTitle = escapeHtml(title.slice(0, 80) || 'Living Canvas 2D');
  const badgeHtml =
    options?.whiteLabel === false
      ? `<div style="position:fixed;right:12px;bottom:12px;padding:4px 10px;border-radius:8px;font:500 11px/1.4 system-ui,sans-serif;color:rgba(240,242,240,0.85);background:rgba(16,20,19,0.72);border:1px solid rgba(255,255,255,0.16);pointer-events:none;z-index:9999;">Living Canvas</div>`
      : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com data:; img-src data:; script-src 'unsafe-inline';" />
  <title>${safeTitle}</title>
</head>
<body>
${safeHtml}
${badgeHtml}
</body>
</html>`;
}

export function buildStandaloneEmbedHtml(
  title: string,
  scene: SceneParams,
  options: { whiteLabel: boolean; transparent?: boolean }
): string {
  if (scene.mode === '2d' && scene.surfaceHtml) {
    return buildSandboxedSurfaceDoc(title, scene.surfaceHtml, { whiteLabel: options.whiteLabel });
  }

  const rawSafeSdf = sanitizeClientSdfCode(scene.sdfCode) ?? 'return vec2(sdRoundBox(p, vec3(0.68), 0.06), 0.0);';
  const safeSdf = /<\/script/i.test(rawSafeSdf)
    ? 'return vec2(sdRoundBox(p, vec3(0.68), 0.06), 0.0);'
    : rawSafeSdf;
  const safeTitle = escapeHtml(title.slice(0, 80) || 'Interactive 3D Sculpture');
  const safeConfig = JSON.stringify({
    metal: scene.metal,
    rough: scene.rough,
    scale: scene.scale,
    turbulence: scene.turbulence,
    color: scene.color,
    accent: scene.accent,
    light: scene.light,
    transparent: Boolean(options.transparent),
  }).replace(/</g, '\\u003c');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body, canvas { width: 100%; height: 100%; display: block; overflow: hidden; }
    body { background: ${options.transparent ? 'transparent' : '#0c0f0e'}; font-family: system-ui, sans-serif; }
    canvas { touch-action: none; cursor: grab; }
    canvas:active { cursor: grabbing; }
    .badge {
      position: fixed; right: 12px; bottom: 12px; padding: 5px 10px;
      border-radius: 999px; font-size: 11px; letter-spacing: 0.04em;
      color: rgba(238,241,239,0.75); background: rgba(16,20,19,0.65);
      border: 1px solid rgba(255,255,255,0.14); pointer-events: none;
    }
  </style>
</head>
<body>
  <canvas id="c" aria-label="${safeTitle}"></canvas>
  ${options.whiteLabel ? '' : '<div class="badge">Made with Living Canvas</div>'}
  <script>
    (function () {
      const cfg = ${safeConfig};
      const canvas = document.getElementById('c');
      const gl = canvas.getContext('webgl2', { alpha: cfg.transparent, antialias: false, powerPreference: 'high-performance' });
      if (!gl) return;

      const vsSrc = '#version 300 es\\nin vec2 p; void main(){ gl_Position = vec4(p,0.0,1.0); }';
      const fsSrc = \`#version 300 es
precision highp float;
out vec4 frag;
uniform vec2 res;
uniform float time, metal, rough, scale, turbulence, yaw, pitch, zoom;
uniform vec3 tint, accent, light;
const float PI = 3.14159265;
mat2 rot(float a){ float c=cos(a),s=sin(a); return mat2(c,-s,s,c); }
float hash31(vec3 p){ p=fract(p*0.1031); p+=dot(p,p.yzx+33.33); return fract((p.x+p.y)*p.z); }
float noise3(vec3 x){ vec3 i=floor(x),f=fract(x); f=f*f*(3.0-2.0*f);
  return mix(mix(mix(hash31(i),hash31(i+vec3(1,0,0)),f.x),mix(hash31(i+vec3(0,1,0)),hash31(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(hash31(i+vec3(0,0,1)),hash31(i+vec3(1,0,1)),f.x),mix(hash31(i+vec3(0,1,1)),hash31(i+vec3(1,1,1)),f.x),f.y),f.z); }
float fbm(vec3 p){ float v=0.0,a=0.55; for(int i=0;i<2;i++){ v+=a*noise3(p); p=p*2.07+vec3(17.1,31.7,11.3); a*=0.45; } return v; }
float smin(float a,float b,float k){ float h=clamp(0.5+0.5*(b-a)/max(k,0.0001),0.0,1.0); return mix(b,a,h)-k*h*(1.0-h); }
float smax(float a,float b,float k){ return -smin(-a,-b,k); }
vec2 opU(vec2 a,vec2 b){ return a.x<b.x?a:b; }
vec2 opSU(vec2 a,vec2 b,float k){ float h=clamp(0.5+0.5*(b.x-a.x)/max(k,0.0001),0.0,1.0); return vec2(mix(b.x,a.x,h)-k*h*(1.0-h),mix(a.y,b.y,h)); }
vec2 opS(vec2 a,vec2 b){ return a.x>-b.x?a:vec2(-b.x,b.y); }
vec2 opSS(vec2 a,vec2 b,float k){ float h=clamp(0.5-0.5*(a.x+b.x)/max(k,0.0001),0.0,1.0); return vec2(mix(a.x,-b.x,h)+k*h*(1.0-h),mix(a.y,b.y,h)); }
vec2 opSI(vec2 a,vec2 b,float k){ float h=clamp(0.5-0.5*(b.x-a.x)/max(k,0.0001),0.0,1.0); return vec2(mix(b.x,a.x,h)+k*h*(1.0-h),mix(a.y,b.y,h)); }
vec3 opRepLim(vec3 p,float s,vec3 lima,vec3 limb){ return p-s*clamp(round(p/max(s,0.001)),lima,limb); }
float sdSphere(vec3 p,float r){ return length(p)-r; }
float sdBox(vec3 p,vec3 b){ vec3 q=abs(p)-b; return length(max(q,0.0))+min(max(q.x,max(q.y,q.z)),0.0); }
float sdRoundBox(vec3 p,vec3 b,float r){ vec3 q=abs(p)-b; return length(max(q,0.0))+min(max(q.x,max(q.y,q.z)),0.0)-r; }
float sdEllipsoid(vec3 p,vec3 r){ vec3 rr=max(r,vec3(0.005)); float k0=length(p/rr),k1=length(p/(rr*rr)); return k0*(k0-1.0)/max(k1,0.0001); }
float sdTorus(vec3 p,vec2 t){ return length(vec2(length(p.xz)-t.x,p.y))-t.y; }
float sdCapsule(vec3 p,vec3 a,vec3 b,float r){ vec3 ba=b-a; float h=clamp(dot(p-a,ba)/max(dot(ba,ba),0.00001),0.0,1.0); return length(p-a-ba*h)-r; }
float sdCylinder(vec3 p,float r,float h){ vec2 d=abs(vec2(length(p.xz),p.y))-vec2(r,h); return min(max(d.x,d.y),0.0)+length(max(d,0.0)); }
float sdCone(vec3 p,float r1,float r2,float h){ vec2 q=vec2(length(p.xz),p.y),k1=vec2(r2,h),k2=vec2(r2-r1,2.0*h),ca=vec2(q.x-min(q.x,(q.y<0.0)?r1:r2),abs(q.y)-h),cb=q-k1+k2*clamp(dot(k1-q,k2)/max(dot(k2,k2),0.0001),0.0,1.0); float s=(cb.x<0.0&&ca.y<0.0)?-1.0:1.0; return s*sqrt(min(dot(ca,ca),dot(cb,cb))); }
float sdOctahedron(vec3 p,float s){ p=abs(p); float m=p.x+p.y+p.z-s; vec3 q; if(3.0*p.x<m)q=p.xyz; else if(3.0*p.y<m)q=p.yzx; else if(3.0*p.z<m)q=p.zxy; else return m*0.57735027; float k=clamp(0.5*(q.z-q.y+s),0.0,s); return length(vec3(q.x,q.y-s+k,q.z-k)); }
float sdHexPrism(vec3 p,vec2 h){ const vec3 k=vec3(-0.8660254,0.5,0.57735); p=abs(p); p.xy-=2.0*min(dot(k.xy,p.xy),0.0)*k.xy; vec2 d=vec2(length(p.xy-vec2(clamp(p.x,-k.z*h.x,k.z*h.x),h.x))*sign(p.y-h.x),p.z-h.y); return min(max(d.x,d.y),0.0)+length(max(d,0.0)); }
float sdLink(vec3 p,float le,float r1,float r2){ vec3 q=vec3(p.x,max(abs(p.y)-le,0.0),p.z); return length(vec2(length(q.xy)-r1,q.z))-r2; }
vec2 sdfSlot(vec3 p, float t, float turb) {
${safeSdf}
}
vec2 map(vec3 p){ p/=max(scale,0.25); p.xz=rot(yaw+time*0.14)*p.xz; p.yz=rot(pitch)*p.yz; vec2 r=sdfSlot(p,time,turbulence); return vec2(r.x*scale,clamp(r.y,0.0,1.0)); }
vec3 calcNormal(vec3 p){ const float h=0.0016; const vec2 k=vec2(1.0,-1.0); return normalize(k.xyy*map(p+k.xyy*h).x+k.yyx*map(p+k.yyx*h).x+k.yxy*map(p+k.yxy*h).x+k.xxx*map(p+k.xxx*h).x); }
void main(){
  vec2 uv=(gl_FragCoord.xy-res*0.5)/res.y;
  vec3 ro=vec3(0.0,0.16,4.3/max(zoom,0.5)), rd=normalize(vec3(uv*2.75,-3.45));
  vec3 bg=mix(vec3(0.018,0.024,0.025),vec3(0.09,0.105,0.10),exp(-dot(uv,uv)*2.3));
  float t=0.0, matMix=0.0; bool hit=false;
  float boundR=1.75*max(scale,0.5), b=dot(ro,rd), c=dot(ro,ro)-boundR*boundR, disc=b*b-c;
  if(disc>0.0){
    float sd=sqrt(disc), tMax=min(10.0,-b+sd); t=max(0.0,-b-sd);
    for(int i=0;i<72;i++){ vec2 m=map(ro+rd*t); if(m.x<0.0015){ hit=true; matMix=m.y; break; } t+=max(m.x*0.72,0.0015); if(t>tMax) break; }
  }
  vec3 col=bg;
  if(hit){
    vec3 p=ro+rd*t, n=calcNormal(p), v=-rd, l1=normalize(vec3(-0.65,0.88,0.74)), l2=normalize(vec3(0.55,0.45,-0.8));
    vec3 alb=mix(tint,accent,matMix);
    float diff=max(dot(n,l1),0.0), rim=pow(1.0-max(dot(n,v),0.0),3.0);
    vec3 h=normalize(l1+v); float spec=pow(max(dot(n,h),0.0),mix(120.0,12.0,rough))*(0.3+0.7*metal);
    col=alb*(0.16+0.95*diff*light)+spec*mix(vec3(1.0),alb,metal)+rim*0.35*mix(vec3(0.7,0.85,1.0),light,0.5);
  }
  col=clamp((col*(2.51*col+0.03))/(col*(2.43*col+0.59)+0.14),0.0,1.0);
  col=pow(col,vec3(1.0/2.2));
  frag=vec4(col, ${options.transparent ? 'hit ? 1.0 : 0.0' : '1.0'});
}\`;

      function compile(type, src){ const s=gl.createShader(type); gl.shaderSource(s,src); gl.compileShader(s); return s; }
      const prog=gl.createProgram();
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
      gl.linkProgram(prog);
      gl.useProgram(prog);

      const buf=gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,3,-1,-1,3]), gl.STATIC_DRAW);
      const loc=gl.getAttribLocation(prog,'p');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc,2,gl.FLOAT,false,0,0);

      let yaw=0, pitch=0.14, zoom=1.0, drag=false, lx=0, ly=0, t0=performance.now();
      canvas.addEventListener('pointerdown', e=>{ drag=true; lx=e.clientX; ly=e.clientY; canvas.setPointerCapture(e.pointerId); });
      canvas.addEventListener('pointermove', e=>{ if(!drag) return; yaw+=(e.clientX-lx)*0.0075; pitch=Math.max(-1.05,Math.min(1.05,pitch+(e.clientY-ly)*0.006)); lx=e.clientX; ly=e.clientY; });
      canvas.addEventListener('pointerup', e=>{ drag=false; if(canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId); });
      canvas.addEventListener('wheel', e=>{ zoom=Math.max(0.68,Math.min(1.6,zoom-e.deltaY*0.0012)); }, { passive: true });

      function frame(now){
        const dpr=Math.min(window.devicePixelRatio||1,1.5);
        const w=Math.max(1,Math.round(window.innerWidth*dpr)), h=Math.max(1,Math.round(window.innerHeight*dpr));
        if(canvas.width!==w||canvas.height!==h){ canvas.width=w; canvas.height=h; gl.viewport(0,0,w,h); }
        gl.uniform2f(gl.getUniformLocation(prog,'res'),w,h);
        gl.uniform1f(gl.getUniformLocation(prog,'time'),(now-t0)/1000);
        gl.uniform1f(gl.getUniformLocation(prog,'metal'),cfg.metal);
        gl.uniform1f(gl.getUniformLocation(prog,'rough'),cfg.rough);
        gl.uniform1f(gl.getUniformLocation(prog,'scale'),cfg.scale);
        gl.uniform1f(gl.getUniformLocation(prog,'turbulence'),cfg.turbulence);
        gl.uniform1f(gl.getUniformLocation(prog,'yaw'),yaw);
        gl.uniform1f(gl.getUniformLocation(prog,'pitch'),pitch);
        gl.uniform1f(gl.getUniformLocation(prog,'zoom'),zoom);
        gl.uniform3fv(gl.getUniformLocation(prog,'tint'),cfg.color);
        gl.uniform3fv(gl.getUniformLocation(prog,'accent'),cfg.accent);
        gl.uniform3fv(gl.getUniformLocation(prog,'light'),cfg.light);
        gl.drawArrays(gl.TRIANGLES,0,3);
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    })();
  </script>
</body>
</html>`;
}
