/* A small 3D engine: one signed-distance object (puck <-> speech bubble, or a rounded square on the send button), raymarched in a fragment shader.
   No library. One hidden WebGL context paints every stage and copies it to small 2D canvases, only while something moves. */
var Shape3D = (function () {
  var FS = [
  'precision highp float;uniform vec2 R;uniform vec3 O;uniform float M,L,P,D,G;',
  'float seg2(vec2 p,vec2 a,vec2 b){vec2 d=b-a;return length(p-a-d*clamp(dot(p-a,d)/dot(d,d),0.,1.));}',
  'float sm2(float a,float b,float k){float h=max(k-abs(a-b),0.)/k;return min(a,b)-h*h*k*.25;}',
  'float bubble(vec2 p){vec2 q=abs(p-vec2(0.,.14))-vec2(.50,.26);float t=clamp((-.30-p.y)/.52,0.,1.);',
  'return sm2(length(max(q,0.))+min(max(q.x,q.y),0.)-.34,seg2(p,vec2(-.30,-.30),vec2(-.46,-.76))-mix(.20,.07,t),.10);}',
  'float key4(vec2 p){vec2 q=abs(p)-.40;return length(max(q,0.))+min(max(q.x,q.y),0.)-.36;}',
  'float sh(vec2 p){return mix(length(p)-.84,G>.5?key4(p):bubble(p),M);}',
  'float map(vec3 p){float d=sh(p.xy);float h=.175+.05*smoothstep(-.04,.34,-d);vec2 w=vec2(d+.15,abs(p.z)-h+.02);return min(max(w.x,w.y),0.)+length(max(w,0.))-.15;}',
  'mat3 rx(float a){float c=cos(a),s=sin(a);return mat3(1,0,0,0,c,s,0,-s,c);}mat3 ry(float a){float c=cos(a),s=sin(a);return mat3(c,0,-s,0,1,0,s,0,c);}mat3 rz(float a){float c=cos(a),s=sin(a);return mat3(c,s,0,-s,c,0,0,0,1);}',
  'vec3 nor(vec3 p){vec2 e=vec2(.004,-.004);return normalize(e.xyy*map(p+e.xyy)+e.yyx*map(p+e.yyx)+e.yxy*map(p+e.yxy)+e.xxx*map(p+e.xxx));}',
  'float box(vec2 q,vec2 c,vec2 s,float a,float f){q-=c;float k=cos(a),n=sin(a);q=mat2(k,-n,n,k)*q;vec2 d=abs(q)-s;return 1.-smoothstep(-f*.35,f,max(d.x,d.y));}',
  'void main(){vec2 uv=(gl_FragCoord.xy*2.-R)/R.y;float z=1.+P*.09-L*.07;uv*=1.13*z;',
  'mat3 m=rx(O.x)*ry(O.y)*rz(O.z);',
  'vec3 ro=vec3(uv*.55,3.),rd=normalize(vec3(uv*.17,-1.));vec3 o=ro*m,d=rd*m;',
  'float t=1.6,mn=9.,mt=t;for(int i=0;i<44;i++){float h=map(o+d*t);if(h<mn){mn=h;mt=t;}if(h<.0015||t>4.6)break;t+=h*.86;}',
  'float px=2.4/R.y;float a=1.-smoothstep(0.,px*1.4,mn);',
  'vec2 sp=(ro+rd*3.).xy-vec2(0.,-.17+.07*P);sp=(vec3(sp,0.)*rz(O.z)).xy;float sd=sh(sp*vec2(1.02,1.));float sa=mix(.34,.55,D)*(1.-smoothstep(-.42,.2,sd))*(1.-.35*P);',
  'vec3 col=vec3(0);if(a>0.){vec3 p=o+d*mt;vec3 n=normalize(m*nor(p));vec3 l=normalize(vec3(-.42,.78,.55));',
  'vec3 base=vec3(.035,.50,.37);float k=clamp(dot(n,l)*.5+.5,0.,1.);k*=k;',
  'col=mix(base*vec3(.25,.30,.42),base*vec3(1.05,1.28,1.25),smoothstep(-.10,.80,k));',
  'float in2=-sh(p.xy);col+=vec3(.01,.05,.045)*pow(1.-clamp(n.z,0.,1.),1.6);',
  'float ao=.84+.16*smoothstep(-1.,.1,n.y);col*=ao;',
  'vec3 r=reflect(vec3(0,0,-1),n);vec2 q=r.xy/(1.05+r.z);',
  'float key=box(q,vec2(-.27,.45),vec2(.30,.075),-.42,.10);float rim=box(q,vec2(.62,-.12),vec2(.035,.34),.2,.10);',
  'float F=.05+.95*pow(1.-clamp(n.z,0.,1.),4.);col+=vec3(1.,.93,.86)*key*.62+vec3(.55,.68,1.)*rim*.30;',
  'col+=F*.34*mix(vec3(.03,.05,.14),vec3(1.,.86,.74),smoothstep(-.4,.9,r.y));',
  'col+=L*(vec3(.06,.26,.20)*smoothstep(.0,.62,in2)+base*.22);',
  'col=1.-exp(-col*vec3(1.25));col=pow(clamp(col,0.,1.),vec3(.4545));}',
  'vec3 sc=mix(vec3(.063,.118,.224),vec3(0.),D);gl_FragColor=vec4(col*a+sc*sa*(1.-a),a+sa*(1.-a));}'].join('\n');
  /* The microphone: same light and tone mapping as FS, but a scene of two materials (key + mic).
     V 1 = seated in the key, V 2 = standing on the key, V 3 = the key is the mic. K 1 = the mic alone, for the recording bar. */
  var MS = [
  FS.slice(0, FS.indexOf('float map(vec3 p)')), 'uniform float K,S,T;', FS.slice(FS.indexOf('mat3 rx('), FS.indexOf('vec3 nor(')),
  'float seg(vec3 p,vec3 a,vec3 b){vec3 d=b-a;return length(p-a-d*clamp(dot(p-a,d)/dot(d,d),0.,1.));}',
  'float sm(float a,float b,float k){float h=max(k-abs(a-b),0.)/k;return min(a,b)-h*h*k*.25;}',
  'float grl(vec3 p,float r,float lo,float hi){float y=p.y-mix(lo,hi,.18);return smoothstep(0.,.03,y)*smoothstep(-.25,.45,-cos(y/r*9.6));}',
  'float mic(vec3 p,float r,float lo,float hi,float c,float w,float k,float f,float g){',
  'float d=length(vec3(p.x,p.y-clamp(p.y,lo,hi),p.z))-r+grl(p,r,lo,hi)*r*.085;',
  'vec3 q=p-vec3(0,c,0);float a=q.y<0.?length(vec2(length(q.xy)-w,q.z)):length(vec3(abs(q.x)-w,q.y-min(q.y,r*.55),q.z));',
  'a=sm(a-k,seg(p,vec3(0,c-w,0),vec3(0,f,0))-k*.95,k);',
  'return min(d,sm(a,seg(p,vec3(-g,f,0),vec3(g,f,0))-k*1.05,k));}',
  'float keyd(vec3 p){float d=M<.001?length(p.xy)-.84:sh(p.xy);float h=.175+.05*smoothstep(-.04,.34,-d);vec2 w=vec2(d+.15,abs(p.z)-h+.02);return min(max(w.x,w.y),0.)+length(max(w,0.))-.15;}',
  'float big(vec3 p){return mic(p/(1.+L*.07),.46,.12,.46,.12,.70,.10,-.86,.32);}',
  'float mk(){return max(1.-smoothstep(.02,.55,M),.03);}',
  'vec3 loc(vec3 p){vec3 q=vec3(p.xy,p.z*S);if(K>.5)return p;',
  '#if V==1', 'q=(q-vec3(0,.02,.33))/(mk()*.93);', '#elif V==2', 'q=(rx(T)*(q-vec3(0,0,.33)))/mk();', '#endif', 'return q;}',
  'vec2 map(vec3 p){vec3 q=loc(p);if(K>.5)return vec2(9.,big(q));float k=mk();',
  '#if V==3', 'if(M<.001)return vec2(9.,big(q));return vec2(9.,mix(big(q),keyd(p),smoothstep(0.,.8,M)));',
  '#else', 'float d=keyd(p);if(k<.04)return vec2(d,9.);',
  '#if V==2', 'float m=min(mic(q,.37,.80,1.06,.74,.54,.075,.05,.20),(length(vec3(q.x,q.y*2.6,q.z))-.36)*.4)*k;',
  '#else', 'float m=mic(q,.30,.08,.40,.06,.50,.078,-.66,.24)*k*.93;', '#endif',
  'return vec2(d,m);', '#endif', '}',
  'float mp(vec3 p){vec2 d=map(p);return min(d.x,d.y);}',
  'vec3 nor(vec3 p){vec2 e=vec2(.004,-.004);return normalize(e.xyy*mp(p+e.xyy)+e.yyx*mp(p+e.yyx)+e.yxy*mp(p+e.yxy)+e.xxx*mp(p+e.xxx));}',
  FS.slice(FS.indexOf('float box('), FS.indexOf('void main()')),
  'void main(){vec2 uv=(gl_FragCoord.xy*2.-R)/R.y;float z=1.+P*.09-(K>.5?0.:L*.07);uv*=1.13*z;mat3 m=rx(O.x)*ry(O.y)*rz(O.z);',
  'vec3 ro=vec3(uv*.55,3.),rd=normalize(vec3(uv*.17,-1.));float dn=0.;',
  '#if V==2', 'if(K<.5){float u=1.-smoothstep(0.,.8,M);dn=.50*u;uv*=1.+.17*u;ro=vec3(uv*.55,3.);rd=normalize(vec3(uv*.17,-1.));}', '#endif',
  'ro.y+=dn;vec3 o=ro*m,d=rd*m;',
  'float t=1.75,mn=9.,mt=t;for(int i=0;i<40;i++){float h=mp(o+d*t);if(h<mn){mn=h;mt=t;}if(h<.0012||t>4.3)break;t+=h*.88;}',
  'float px=2.4/R.y;float a=1.-smoothstep(0.,px*1.4,mn-.0016);',
  'vec2 sp=(ro+rd*3.).xy-vec2(0.,-.17+.07*P);float fl=K;float s1=sh((vec3(sp,0.)*rz(O.z)).xy*vec2(1.02,1.));vec2 e=sp-vec2(.06,-.78);float s2=length(e*vec2(1.,2.8))-.66;',
  '#if V>1', 'fl=max(fl,1.-smoothstep(0.,.6,M));', '#endif',
  '#if V==2', 'if(K<.5)s2=length((sp-vec2(.04,-.22))*vec2(1.,1.7))-.98;', '#endif',
  'float sd=mix(s1,s2,fl);float sa=mix(.34,.55,D)*(1.-smoothstep(-.42,.2,sd))*(1.-.35*P);',
  'vec3 col=vec3(0);if(a>0.){vec3 p=o+d*mt;vec3 no=nor(p);vec3 n=normalize(m*no);vec3 l=normalize(vec3(-.42,.78,.55));vec2 id=map(p);float isM=step(id.y,id.x);',
  'vec3 ld=normalize(vec3(-.42,.78,.75))*m;float sv=1.,st=.05;if(isM<.5){if(M<.55)for(int i=0;i<11;i++){float h=map(p+no*.02+ld*st).y;sv=min(sv,7.*h/st);st+=clamp(h*.8,.04,.2);if(sv<.02||st>1.2)break;}}sv=clamp(sv,0.,1.);sv=sv*sv*(3.-2.*sv);',
  'float oc=1.;for(int i=1;i<3;i++){float e=.09*float(i);oc-=(e-mp(p+no*e))*1.5/float(i);}oc=clamp(oc,.25,1.);',
  'float k=clamp(dot(n,l)*.5+.5,0.,1.);k*=k;k*=mix(.66,1.,sv);',
  'vec3 org=vec3(.035,.50,.37);vec3 r=reflect(vec3(0,0,-1),n);vec2 q=r.xy/(1.05+r.z);float F=.05+.95*pow(1.-clamp(n.z,0.,1.),4.);',
  'float key=box(q,vec2(-.27,.45),vec2(.30,.075),-.42,.10);float rim=box(q,vec2(.62,-.12),vec2(.035,.34),.2,.10);',
  'vec3 a1=mix(org*vec3(.25,.30,.42),org*vec3(1.05,1.28,1.25),smoothstep(-.10,.80,k));a1+=vec3(.01,.05,.045)*pow(1.-clamp(n.z,0.,1.),1.6);a1*=.84+.16*smoothstep(-1.,.1,n.y);a1+=vec3(1.,.93,.86)*key*.62*sv+vec3(.55,.68,1.)*rim*.30;a1+=F*.34*mix(vec3(.03,.05,.14),vec3(1.,.86,.74),smoothstep(-.4,.9,r.y));a1*=mix(oc,1.,.45);',
  'a1+=L*(1.-isM)*vec3(.06,.26,.20);vec3 c1=1.-exp(-a1*vec3(1.25));',
  'float w=K*D;', '#if V==2', 'w=D;', '#endif',
  'vec3 nb=mix(vec3(.0085,.021,.066),vec3(.80,.72,.60),w);',
  'vec3 a2=mix(nb*mix(.38,.30,w),nb*mix(2.1,1.25,w),smoothstep(.02,.92,k));a2+=vec3(1.,.96,.92)*key*.5*sv+vec3(.45,.62,1.)*rim*mix(.34,.10,w);a2+=F*mix(.42,.18,w)*mix(vec3(.05,.08,.2),vec3(.75,.85,1.),smoothstep(-.4,.9,r.y));a2*=mix(oc,1.,.25);',
  'vec3 g=loc(p);float r0=.46,l0=.12,h0=.46;', '#if V==1', 'if(K<.5){r0=.30;l0=.08;h0=.40;}', '#elif V==2', 'if(K<.5){r0=.37;l0=.80;h0=1.06;}', '#endif',
  'float gv=grl(g,r0,l0,h0)*step(length(vec3(g.x,g.y-clamp(g.y,l0,h0),g.z)),r0*1.06)*(1.-smoothstep(0.,.3,M));',
  'vec3 c2=1.-exp(-a2*1.35);vec3 gc=mix(vec3(.80,.80,.84),vec3(.045,.075,.19),w)*(.62+.42*k);c2=mix(c2,gc,gv*mix(.94,.80,w));c2=mix(c2,vec3(.08,.72,.55)*(.75+.5*k),gv*clamp(L*1.25,0.,1.));',
  '#if V==3', 'c2=mix(c1,vec3(.10,.018,.03),gv*.80);c2=mix(c2,vec3(1.,.72,.42),gv*clamp(L*1.3,0.,.9));', '#endif',
  'col=mix(c1,c2,isM);col=pow(clamp(col,0.,1.),vec3(.4545));}',
  'vec3 sc=mix(vec3(.063,.118,.224),vec3(0.),D);gl_FragColor=vec4(col*a+sc*sa*(1.-a),a+sa*(1.-a));}'].join('\n');
  var cv, gl, PR = {}, U = {}, ok = null, stages = [], raf = 0, stat = { draws: 0, ms: 0 };

  function init() {
    if (ok !== null) return ok;
    try {
      cv = document.createElement('canvas'); cv.width = cv.height = 16;
      gl = cv.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'low-power' });
      if (!gl) return (ok = false);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      cv.addEventListener('webglcontextlost', function (e) { e.preventDefault(); ok = false; stages.forEach(function (s) { s.on = false; s.host.classList.remove('live'); }); });
      return (ok = true);
    } catch (e) { console.warn('3D off:', e.message); return (ok = false); }
  }
  /* two steps, so the driver can compile in the background and the page never waits for it */
  function start(v) {
    if (PR[v]) return PR[v]; var pr = gl.createProgram();
    [[gl.VERTEX_SHADER, 'attribute vec2 p;void main(){gl_Position=vec4(p,0,1);}'], [gl.FRAGMENT_SHADER, v ? '#define V ' + v + '\n' + MS : FS]].forEach(function (s) { var o = gl.createShader(s[0]); gl.shaderSource(o, s[1]); gl.compileShader(o); gl.attachShader(pr, o); });
    gl.bindAttribLocation(pr, 0, 'p'); gl.linkProgram(pr); return (PR[v] = { p: pr, u: null });
  }
  function prog(v) {
    var c = start(v);
    if (!c.u) {
      if (!gl.getProgramParameter(c.p, gl.LINK_STATUS)) throw new Error(gl.getAttachedShaders(c.p).map(function (o) { return gl.getShaderInfoLog(o); }).join('') || gl.getProgramInfoLog(c.p));
      c.u = {}; ['R', 'O', 'M', 'L', 'P', 'D', 'G', 'K', 'S', 'T'].forEach(function (n) { c.u[n] = gl.getUniformLocation(c.p, n); });
    }
    gl.useProgram(c.p); U = c.u;
  }
  function warm(v, done) {
    if (reduced() || !init()) return; var c = start(v), x = gl.getExtension('KHR_parallel_shader_compile');
    (function poll() { if (x && !gl.getProgramParameter(c.p, x.COMPLETION_STATUS_KHR)) return setTimeout(poll, 40);
      try { paint(16, { mic: v, m: 0, up: true }); c.ok = true; if (done) done(); } catch (e) { console.warn('3D off:', e.message); ok = false; } })();
  }
  function paint(px, s) {
    if (s.mic) px = Math.round(px * (s.fine ? 2 : 1.5)); prog(s.mic || 0);
    if (cv.width !== px) { cv.width = cv.height = px; }
    gl.viewport(0, 0, px, px); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(U.R, px, px); gl.uniform3f(U.O, s.rx || 0, s.ry || 0, s.rz || 0);
    gl.uniform1f(U.M, s.m == null ? 1 : s.m); gl.uniform1f(U.L, s.level || 0); gl.uniform1f(U.P, s.press || 0);
    gl.uniform1f(U.D, document.documentElement.dataset.theme === 'night' ? 1 : 0);
    gl.uniform1f(U.G, s.up ? 1 : 0); // up: the send button
    if (s.mic) { gl.uniform1f(U.K, s.bare ? 1 : 0); gl.uniform1f(U.S, s.side || 1); gl.uniform1f(U.T, s.rx || 0); }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  /* host: element holding still image(s) and a <canvas>. tick(state, t, dt) returns false when it comes to rest. */
  function Stage(host, state, tick) {
    var c = host.querySelector('canvas'), ctx = c.getContext('2d'), self = { host: host, s: state, on: false, last: 0 };
    self.frame = function (now) {
      var dt = Math.min(.05, (now - (self.last || now - 16)) / 1000); self.last = now;
      var go = tick(state, now / 1000, dt);
      var px = Math.min(480, Math.round(host.clientWidth * Math.min(devicePixelRatio || 1, 2.6)));
      if (px > 0) {
        if (c.width !== px) c.width = c.height = px;
        var t0 = performance.now(); paint(px, state);
        ctx.clearRect(0, 0, px, px); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(cv, 0, 0, px, px);
        stat.draws++; stat.ms += performance.now() - t0; host.classList.add('live');
      }
      if (go === false) { self.on = false; self.last = 0; }
    };
    self.wake = function () { if (reduced() || !init() || (state.mic && !(PR[state.mic] && PR[state.mic].ok))) return false; try { if (!state.mic) prog(0); } catch (e) { console.warn('3D off:', e.message); return (ok = false); } self.on = true; if (!raf) raf = requestAnimationFrame(loop); return true; };
    self.stop = function () { self.on = false; self.last = 0; };
    stages.push(self); return self;
  }
  function loop(now) {
    raf = 0; if (document.hidden) return;
    var any = false; stages.forEach(function (s) { if (s.on) { s.frame(now); any = any || s.on; } });
    if (any && !raf) raf = requestAnimationFrame(loop);
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden && !raf && stages.some(function (s) { return s.on; })) raf = requestAnimationFrame(loop); });
  function reduced() { return matchMedia('(prefers-reduced-motion: reduce)').matches; }
  function still(px, s) { if (!init()) return ''; paint(px, s); var o = document.createElement('canvas'); o.width = o.height = px; o.getContext('2d').drawImage(cv, 0, 0, px, px); return o.toDataURL('image/webp', .86); }
    function bench(px, n, mic) { if (!init()) return null; if (mic) { paint(16, { mic: mic }); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); } var b = new Uint8Array(4), t = performance.now(); for (var i = 0; i < n; i++) { paint(px, mic ? { m: 0, mic: mic, up: true, ry: i * .05, rx: .3 } : { m: 1, ry: i * .05, rx: .2 }); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, b); }
    var e = gl.getExtension('WEBGL_debug_renderer_info'); return { px: px, msPerFrame: +((performance.now() - t) / n).toFixed(3), gpu: e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : '?' }; }
  return { Stage: Stage, still: still, warm: warm, bench: bench, stat: stat, reduced: reduced };
})();
