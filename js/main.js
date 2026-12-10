// Pure WebGL 1.0 Main Application, Shader Pipeline, Camera Controls, and UI State
let gl, shaderProgram;
let yoshiNode, toadNode, bowserJrNode;
let environmentNode, sunShadow;
let lightingMode = "day";

let viewMode = "env";    // 'all', 'yoshi', 'toad', 'bowserjr'
let animMode = "walk";    // 'walk' (combined movement), 'action', 'idle'
let storyboardScene = false;
let storyboardTime = 0;
let storyboardCamera = null;

// Camera Orbit State
let camYaw = 0.0;
let camPitch = 0.20;
let camDist = 7.8;
let camTarget = [0, 1.35, 0];

const VS_SOURCE = `
    attribute vec3 aPosition;
    attribute vec3 aNormal;

    uniform mat4 uProjectionMatrix;
    uniform mat4 uViewMatrix;
    uniform mat4 uModelMatrix;
    uniform mat3 uNormalMatrix;
    uniform mat4 uLightMatrix;
    uniform mediump float uMaterialKind;

    varying vec3 vNormal;
    varying vec3 vWorldPos;
    varying vec4 vShadowCoord;

    void main() {
        vec4 worldPos = uModelMatrix * vec4(aPosition, 1.0);
        vWorldPos = worldPos.xyz;
        vShadowCoord = uLightMatrix * (worldPos + vec4(normalize(uNormalMatrix * aNormal)*0.055,0.0));
        vNormal = normalize(uNormalMatrix * aNormal);
        gl_Position = uProjectionMatrix * uViewMatrix * worldPos;
    }
`;

const FS_SOURCE = `
    #ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
    #else
    precision mediump float;
    #endif

    varying vec3 vNormal;
    varying vec3 vWorldPos;
    varying vec4 vShadowCoord;

    uniform vec3 uColor;
    uniform float uShininess;
    uniform vec3 uCameraPos;
    uniform float uChecker;
    uniform mediump float uMaterialKind;
    uniform vec4 uContactShadows[12];
    uniform vec3 uShadowLift;
    uniform sampler2D uShadowMap;
    uniform float uShadowTexel;
    uniform float uShadowEnabled;
    uniform float uGolden;

    float sunVisibility(vec3 normal,vec3 light) {
        if(uShadowEnabled<0.5)return 1.0;
        vec3 coord=vShadowCoord.xyz/vShadowCoord.w*0.5+0.5;
        if(coord.x<0.002||coord.x>0.998||coord.y<0.002||coord.y>0.998||coord.z>1.0||coord.z<0.0)return 1.0;
        float bias=max(0.0012,0.0020*(1.0-max(dot(normal,light),0.0)));
        float visible=0.0;
        for(int x=-1;x<=1;x++)for(int y=-1;y<=1;y++) {
            vec2 encoded=texture2D(uShadowMap,coord.xy+vec2(float(x),float(y))*uShadowTexel*1.8).rg;
            float depth=dot(encoded,vec2(1.0,1.0/255.0));
            visible+=step(coord.z-bias,depth);
        }
        return visible/9.0;
    }

    void main() {
        vec3 N = normalize(vNormal);
        vec3 V = normalize(uCameraPos - vWorldPos);

        // Warm sunlight, a blue sky fill, and a broad rear light for a full orbit.
        vec3 L1 = normalize(vec3(5.0, 9.0, 7.0));
        float diff1 = max(dot(N, L1), 0.0);
        vec3 H1 = normalize(L1 + V);
        float spec1 = pow(max(dot(N, H1), 0.0), max(8.0,uShininess)) * 0.24;
        vec3 L2 = normalize(vec3(-6.0, 4.0, 2.0));
        float diff2 = max(dot(N, L2), 0.0);
        float back = max(dot(N, normalize(vec3(-3.0,5.0,-7.0))),0.0);
        float hemi = 0.5 + 0.5 * N.y;
        vec3 ambient = mix(vec3(0.32,0.29,0.23),vec3(0.49,0.57,0.65),hemi);
        ambient=mix(ambient,ambient*vec3(1.0,0.83,0.75),uGolden*0.45);
        // Distant hills use an even storybook fill, avoiding shadow-map aliasing at the horizon.
        float visibility=uMaterialKind>6.5?1.0:sunVisibility(N,L1);
        float rim = pow(1.0-max(dot(N,V),0.0),3.0)*back*0.13;

        vec3 material = uColor;
        if (uChecker > 0.5) {
            vec3 axis = abs(N);
            vec2 uv = axis.z > 0.5 ? vWorldPos.xy : (axis.x > 0.5 ? vWorldPos.zy : vWorldPos.xz);
            float tile = mod(floor((uv.x + 0.013) / 0.52) + floor((uv.y + 0.013) / 0.52), 2.0);
            material = mix(vec3(0.43, 0.25, 0.12), vec3(0.76, 0.54, 0.29), tile);
        }
        if (uMaterialKind > 0.5 && uMaterialKind < 1.5) {
            // Subtle broad grass variation avoids a perfectly flat solid fill.
            float variation=sin(vWorldPos.x*2.1+sin(vWorldPos.z*1.3))*sin(vWorldPos.z*2.7);
            material *= 1.0 + variation*0.035;
        }
        vec3 sunColor=mix(vec3(1.0,0.94,0.80),vec3(1.0,0.69,0.40),uGolden);
        vec3 lighting = ambient + sunColor*diff1*0.65*visibility
            + vec3(0.66,0.80,1.0)*diff2*0.23 + vec3(0.81,0.90,1.0)*back*0.23;
        vec3 finalColor = material * lighting + sunColor*spec1*visibility + vec3(0.74,0.86,1.0)*rim;
        if (uMaterialKind > 0.5 && uMaterialKind < 1.5) {
            // Soft geometric contact footprints, limited to each receiving surface height.
            float occlusion=0.0;
            for(int i=0;i<3;i++) {
                vec4 s=uContactShadows[i];
                if (s.w <= 0.0) continue;
                vec2 delta=(vWorldPos.xz-s.xy)/max(s.w,0.01);
                delta.y *= 1.35;
                float lift = i==0 ? uShadowLift.x : (i==1 ? uShadowLift.y : (i==2 ? uShadowLift.z : 0.0));
                delta /= 1.0 + lift*0.45;
                float mask=(1.0-smoothstep(0.1,1.3,dot(delta,delta)))/(1.0+lift*2.5);
                float receiver=1.0-smoothstep(0.025,0.12,abs(vWorldPos.y-s.z));
                occlusion=max(occlusion,mask*receiver*0.18);
            }
            finalColor *= 1.0-occlusion*max(N.y,0.0);
        }
        if(uMaterialKind > 1.5 && uMaterialKind < 2.5) {
            float ripple=sin(vWorldPos.z*9.0+sin(vWorldPos.x*7.0))*0.5+0.5;
            float glint=pow(max(dot(N,H1),0.0),50.0);
            finalColor=mix(finalColor,vec3(0.42,0.89,0.97),ripple*0.18)+vec3(0.7,0.92,1.0)*glint*0.32;
        }
        if(uMaterialKind > 2.5 && uMaterialKind < 3.5) {
            finalColor=material*vec3(1.12,1.04,0.86);
        }
        if(uMaterialKind > 3.5 && uMaterialKind < 4.5) {
            float grain=sin(vWorldPos.x*43.0)*sin(vWorldPos.z*37.0);
            finalColor *= 1.0+grain*0.025;
        }
        if(uMaterialKind > 4.5 && uMaterialKind < 5.5) {
            float flow=sin(vWorldPos.x*38.0+sin(vWorldPos.y*4.0))*0.5+0.5;
            float foam=pow(flow,12.0);
            finalColor=mix(vec3(0.20,0.65,0.81),vec3(0.80,0.97,1.0),foam*0.78+0.16);
        }
        // Gentle highlight compression retains bright surfaces and saturated colors.
        finalColor=finalColor/(vec3(1.0)+finalColor*0.10);
        float fog = smoothstep(18.0, 55.0, distance(uCameraPos, vWorldPos)) * 0.62;
        finalColor = mix(finalColor, mix(vec3(0.64,0.85,0.93),vec3(0.96,0.77,0.59),uGolden), fog);
        gl_FragColor = vec4(finalColor, 1.0);
    }
`;



function compileShader(gl, type, source) {
    const s = gl.createShader(type);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(s));
    }
    return s;
}

function initWebGL() {
    const canvas = document.getElementById("glcanvas");
    gl = canvas.getContext("webgl", { antialias: true });
    if (!gl) {
        alert("Browser Anda tidak mendukung WebGL!");
        return;
    }

    const vs = compileShader(gl, gl.VERTEX_SHADER, VS_SOURCE);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FS_SOURCE);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);

    shaderProgram = {
        program: prog,
        aPosition: gl.getAttribLocation(prog, "aPosition"),
        aNormal: gl.getAttribLocation(prog, "aNormal"),
        uProjectionMatrix: gl.getUniformLocation(prog, "uProjectionMatrix"),
        uViewMatrix: gl.getUniformLocation(prog, "uViewMatrix"),
        uModelMatrix: gl.getUniformLocation(prog, "uModelMatrix"),
        uNormalMatrix: gl.getUniformLocation(prog, "uNormalMatrix"),
        uColor: gl.getUniformLocation(prog, "uColor"),
        uShininess: gl.getUniformLocation(prog, "uShininess"),
        uCameraPos: gl.getUniformLocation(prog, "uCameraPos"),
        uChecker: gl.getUniformLocation(prog, "uChecker"),
        uMaterialKind: gl.getUniformLocation(prog, "uMaterialKind"),
        uContactShadows: gl.getUniformLocation(prog, "uContactShadows[0]"),
        uShadowLift: gl.getUniformLocation(prog, "uShadowLift"),
        uLightMatrix: gl.getUniformLocation(prog,"uLightMatrix"),
        uShadowMap: gl.getUniformLocation(prog,"uShadowMap"),
        uShadowTexel: gl.getUniformLocation(prog,"uShadowTexel"),
        uShadowEnabled: gl.getUniformLocation(prog,"uShadowEnabled"),
        uGolden: gl.getUniformLocation(prog,"uGolden")
    };

    gl.enableVertexAttribArray(shaderProgram.aPosition);
    gl.enableVertexAttribArray(shaderProgram.aNormal);
    gl.enable(gl.DEPTH_TEST);

    // Original character models are preserved; environment owns the shared ground height.
    yoshiNode    = createYoshi(gl);
    toadNode     = createToad(gl);
    bowserJrNode = createBowserJr(gl);
    environmentNode = createMarioEnvironment(gl);

    sunShadow=createSunShadowPipeline(gl);
    setupMouseControls(canvas);
    setupCharacterShortcuts();
    setViewMode("env");
    requestAnimationFrame(renderLoop);
}


function setViewMode(mode) {
    viewMode = mode;

    // Update tombol aktif
    document.querySelectorAll(
        "#btn-env, #btn-all, #btn-yoshi, #btn-toad, #btn-bowserjr"
    ).forEach(b => {
        const active = b.id === "btn-" + mode;

        b.classList.toggle("active", active);
        b.setAttribute("aria-pressed", active);
    });

    // MODE ENVIRONMENT
    if (mode === "env") {
        camDist = 19.0;
        camTarget = [0, 1.2, 1.0];
        camYaw = 0.13;
        camPitch = 0.36;
    }

    // MODE SEMUA KARAKTER
    else if (mode === "all") {
        camDist = 11.5;
        camTarget = [0, 1.05, 1.0];
        camYaw = 0.0;
        camPitch = 0.18;
    }

    // MODE INDIVIDUAL
    else {
        // Use the default world view, keeping the entire walking area visible.
        camDist = 19.0;
        camTarget = [0, 1.2, 1.0];
        camYaw = 0.13;
        camPitch = 0.36;
    }
}

function setAnimMode(mode) {
    animMode = mode;
    if (mode === 'idle' && yoshiNode) yoshiNode.eggMode = false;
    document.querySelectorAll("#anim-idle, #anim-walk, #anim-action").forEach(b => {
        const active = b.id === "anim-" + mode;
        b.classList.toggle("active", active);
        b.setAttribute("aria-pressed", active);
    });
    setViewMode(viewMode);
}

function setSceneMode(mode) {
    if (mode === 'idle' || mode === 'walk') {
        storyboardScene = false;
        animMode = mode;
        yoshiNode.eggMode = false;
        setViewMode('env');
    } else if (mode === 'trailer') {
        storyboardScene = true;
        storyboardTime = 0;
        storyboardCamera = null;
        lastTimestamp = 0;
    }
}

// Available anywhere on the page, without clicking the canvas first.
function setupCharacterShortcuts() {
    const modes = { '0': 'env', '1': 'bowserjr', '2': 'toad', '3': 'yoshi' };
    window.addEventListener('keydown', event => {
        if (event.ctrlKey || event.altKey || event.metaKey) return;
        const target = event.target;
        if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
        const key = event.key.toLowerCase();
        if (key === 'z') {
            if (!event.repeat) window.location.assign('trailer-player.html');
            event.preventDefault();
            return;
        }
        if (key === 't') {
            if (!event.repeat && yoshiNode) {
                if (animMode !== 'walk') setAnimMode('walk');
                if (!yoshiNode.eggMode) {
                    yoshiNode.eggMode = true;
                    yoshiNode.eggStartedAt = accumTime;
                }
            }
            event.preventDefault();
            return;
        }
        if (key === 'p' || key === 'o' || key === 'i') {
            setSceneMode(key === 'p' ? 'idle' : key === 'o' ? 'walk' : 'trailer');
            event.preventDefault();
            return;
        }
        if (Object.prototype.hasOwnProperty.call(modes, event.key)) {
            setViewMode(modes[event.key]);
            event.preventDefault();
        }
    });
}

function setupMouseControls(canvas) {
    const pointers=new Map();
    let gesture=null;
    function pan(dx,dy) {
        const speed=camDist*0.00065;
        const right=[Math.cos(camYaw),0,-Math.sin(camYaw)];
        const up=[-Math.sin(camYaw)*Math.sin(camPitch),Math.cos(camPitch),-Math.cos(camYaw)*Math.sin(camPitch)];
        camTarget=camTarget.map((v,i)=>v-dx*speed*right[i]+dy*speed*up[i]);
    }
    canvas.addEventListener('pointerdown',e=>{
        if(e.pointerType==='mouse'&&e.button!==0&&e.button!==2)return;
        pointers.set(e.pointerId,{x:e.clientX,y:e.clientY,button:e.button});
        canvas.setPointerCapture(e.pointerId);gesture=null;
    });
    canvas.addEventListener('pointermove',e=>{
        const previous=pointers.get(e.pointerId);if(!previous)return;
        const dx=e.clientX-previous.x,dy=e.clientY-previous.y;
        pointers.set(e.pointerId,{...previous,x:e.clientX,y:e.clientY});
        if(pointers.size===2) {
            const [a,b]=[...pointers.values()];
            const next={x:(a.x+b.x)/2,y:(a.y+b.y)/2,distance:Math.hypot(a.x-b.x,a.y-b.y)};
            if(gesture){pan(next.x-gesture.x,next.y-gesture.y);camDist=Math.max(2,Math.min(40,camDist*gesture.distance/Math.max(1,next.distance)));}
            gesture=next;
        } else if(previous.button===2)pan(dx,dy);
        else {camYaw-=dx*0.008;camPitch=Math.max(-0.35,Math.min(1.3,camPitch+dy*0.008));}
    });
    function release(e){pointers.delete(e.pointerId);gesture=null;}
    canvas.addEventListener('pointerup',release);canvas.addEventListener('pointercancel',release);
    canvas.addEventListener('lostpointercapture',release);
    canvas.addEventListener('contextmenu',e=>e.preventDefault());
    canvas.addEventListener('dblclick',()=>setViewMode(viewMode));
    canvas.addEventListener('wheel',e=>{e.preventDefault();camDist=Math.max(2,Math.min(40,camDist+e.deltaY*0.004));},{passive:false});
    canvas.addEventListener('keydown',e=>{
        if(e.key==='ArrowLeft')camYaw-=0.08;
        else if(e.key==='ArrowRight')camYaw+=0.08;
        else if(e.key==='ArrowUp')camPitch=Math.min(1.3,camPitch+0.05);
        else if(e.key==='ArrowDown')camPitch=Math.max(-0.35,camPitch-0.05);
        else if(e.key.toLowerCase()==='r') {
            if (storyboardScene) storyboardCamera = null;
            else setViewMode(viewMode);
        }
        else return;
        e.preventDefault();
    });
}

let accumTime = 0;
let lastTimestamp = 0;

// One simple movement set. Joint rotation is handled by each character's walk pose.
function applyWalkMovement(character, t, followerIndex = 0) {
    // Toad leads, Bowser Jr. follows, and Yoshi follows Bowser Jr.
    // Each follower is 120 degrees behind the character it is chasing.
    const angle = t * 0.45 - followerIndex * Math.PI * 2 / 3;
    const radius = 2.0;
    const centerZ = environmentNode.walkCenterZ;
    character.position[0] = Math.cos(angle) * radius;
    character.position[2] = centerZ + Math.sin(angle) * radius;
    // The model faces +Z, so yaw -angle aligns it with the circle's tangent.
    character.rotation[1] = -angle;
    // Scaling is demonstrated by the eyelid blink in animateBlink().
    // Arbitrary-axis rotation: a gentle sway about the diagonal axis (1, 0, 1)
    // for characters that do not define their own arbitrary-axis animation.
    if (!character.customArbitraryAxis) {
        character.animAxis = [1, 0, 1];
        character.animAxisAngle = Math.sin(t * 4.5) * 0.09;
    }
}

function renderTrailerScene(t) {
    const y = yoshiNode, b = bowserJrNode, toad = toadNode;
    const ground = environmentNode.surfaceY;
    const mix = (a, b, q) => a + (b - a) * q;
    const ease = value => { value = Math.max(0, Math.min(1, value)); return value * value * (3 - 2 * value); };
    function pose(character, time, mode, x, z, yaw, jump = false) {
        character.visible = true;
        character.animate(time, mode);
        character.setTransform([x, 0, z], [0, yaw, 0]);
        if (character.restFootY === undefined) {
            character.animate(0, 'idle'); character.restFootY = characterFootY(character); character.animate(time, mode);
        }
        const foot = characterFootY(character);
        character.position[1] = ground - (jump ? Math.min(foot, character.restFootY) : foot);
    }
    function camera(target, distance, yaw, pitch) {
        if (!storyboardCamera) {
            camTarget = target; camDist = distance; camYaw = yaw; camPitch = pitch;
            storyboardCamera = { target: [...target], distance, yaw, pitch };
        }
    }
    lightingMode = t > 29 ? 'golden' : 'day';
    pose(y, t, 'idle', -4.2, 5.2, 0.45);
    pose(toad, t, 'idle', 1.4, 6.4, -0.2);
    pose(b, t, 'idle', -2, 6.2, 0.8);
    if (t < 4) {
        y.visible = b.visible = false;
        camera([0, 0.2, -1], mix(26, 19, ease(t / 4)), 0.32 - t * 0.03, 0.34);
    } else if (t < 12) {
        const q = t - 4, a = q * 0.65, r = 2.25, center = environmentNode.walkCenterZ;
        pose(toad, t * 1.55, 'walk', Math.cos(a) * r, center + Math.sin(a) * r, -a, true);
        pose(b, t * 1.45, 'walk', Math.cos(a - 1.12) * r, center + Math.sin(a - 1.12) * r, -a + 1.12);
        y.visible = false;
        camera([0, 1.575, center], 10.8, 0.18 + Math.sin(q * 0.2) * 0.16, 0.19);
    } else if (t < 16) {
        const q = t - 12;
        pose(b, 0.45 + q * 0.28, 'action', -1.65, 6, Math.PI / 2);
        pose(toad, q * 0.8, 'action', 1.6, 6.1, -Math.PI / 2, true);
        y.visible = false;
        camera([0, -0.7, 6], 8.5, 0.12, 0.13);
    } else if (t < 20) {
        const q = t - 16;
        pose(y, t, 'walk', mix(-4, -1.6, ease(q / 3)), 7.2, Math.PI / 2);
        pose(b, t, 'idle', 1.5, 7.2, -Math.PI / 2);
        pose(toad, t, 'idle', 3.3, 6.1, -Math.PI / 2);
        camera([-1.4, -0.65, 7.2], mix(7, 8.5, ease(q / 4)), 0.32, 0.16);
    } else if (t < 25) {
        const q = t - 20;
        pose(y, 0.52 + q * 0.18, 'action', -1.15, 7.2, Math.PI / 2);
        pose(b, t, 'idle', 1.05, 7.2, -Math.PI / 2);
        pose(toad, t, 'idle', 3.1, 6.1, -Math.PI / 2);
        const head = findSceneNode(y, 'YoshiHead'); head.animRot = [0, 0, 0];
        if (q > 0.65) {
            const recoil = ease((q - 0.65) / 0.7);
            b.position[0] += recoil * 0.9;
            b.animAxis = [1, 0, 1]; b.animAxisAngle = -Math.sin(Math.min(1, (q - 0.65) / 1.2) * Math.PI / 2) * 0.6;
            b.position[1] = ground - characterFootY(b);
        }
        camera([0.2, -0.7, 7.1], 8.8, 0.15, 0.18);
    } else if (t < 29) {
        const q = t - 25;
        pose(y, t, 'idle', -1.1, 7.2, 0.25);
        pose(toad, q * 0.7, 'action', 1.2, 7.2, -0.2, true);
        pose(b, t * 1.5, 'walk', mix(2.8, 9, ease(q / 4)), 6.7, Math.PI / 2);
        b.animAxis = [1, 0, 1]; b.animAxisAngle = Math.sin(q * 9) * 0.16;
        b.position[1] = ground - characterFootY(b);
        camera([0.3, -0.75, 7.1], 9.3, -0.12, 0.16);
    } else if (t < 33) {
        const q = t - 29;
        pose(y, t, 'idle', -1.15, 7.1, 0.15);
        pose(toad, q * 0.7, 'action', 1.15, 7.1, -0.15, true);
        b.visible = false;
        camera([0, -0.6, 7], mix(8.5, 7.2, ease(q / 4)), 0.12 - q * 0.04, 0.15);
    } else {
        const q = t - 33;
        pose(y, t, 'idle', -2.8, 0.15, 0.15); y.position[1] = -characterFootY(y);
        pose(toad, t, 'idle', 0, 0, 0); toad.position[1] = -characterFootY(toad);
        pose(b, t, 'idle', 2.8, 0.15, -0.2); b.position[1] = -characterFootY(b);
        camera([0, 1, -1], 18.5 - q * 0.25, 0.12, 0.25);
    }
    renderWorld([environmentNode, y, toad, b], t >= 33 ? 0 : ground);
}

function findSceneNode(root, name) {
    if (root.name === name) return root;
    for (const child of root.children) {
        const found = findSceneNode(child, name);
        if (found) return found;
    }
}

function renderLoop(timestamp) {
    if (window.Trailer && window.Trailer.active) {
        window.Trailer.frame(timestamp);
        requestAnimationFrame(renderLoop);
        return;
    }
    const dt=lastTimestamp?Math.min(0.05,(timestamp-lastTimestamp)*0.001):0;
    lastTimestamp=timestamp;accumTime+=dt;
    const canvas=gl.canvas,ratio=Math.min(window.devicePixelRatio||1,1.5);
    const width=Math.round(canvas.clientWidth*ratio),height=Math.round(canvas.clientHeight*ratio);
    if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
    if (storyboardScene) {
        storyboardTime += dt;
        renderTrailerScene(storyboardTime);
        requestAnimationFrame(renderLoop);
        return;
    }
    const poseMode = animMode === 'walk' ? 'combined' : animMode;
    const poseTime = animMode === 'idle' ? 1 : accumTime;
    yoshiNode.animate(poseTime,poseMode);toadNode.animate(poseTime,poseMode);bowserJrNode.animate(poseTime,poseMode);
    if (animMode === 'idle') {
        // Keep the body still and apply blinking after resetting the pose.
        for (const character of [yoshiNode, toadNode, bowserJrNode]) {
            character.resetAnim();
            animateBlink(character, accumTime);
        }
    }
    yoshiNode.setTransform([-2.8,0,0.15],[0,0.15,0]);
    toadNode.setTransform([0,0,0]);bowserJrNode.setTransform([2.8,0,0.15],[0,-0.20,0]);
    const standingY = environmentNode.surfaceY;
    // Ground idle feet and prevent animated soles penetrating the stage; preserve upward jumps.
    const chaseOrder = [toadNode, bowserJrNode, yoshiNode];
    for (const character of [yoshiNode, toadNode, bowserJrNode]) {
        if (character.restFootY === undefined) {
            const animation = poseMode;
            character.animate(0, 'idle');
            character.restFootY = characterFootY(character);
            character.animate(poseTime, animation);
            if (animMode === 'idle') {
                character.resetAnim();
                animateBlink(character, accumTime);
            }
        }
        if (animMode === 'walk') applyWalkMovement(character, accumTime, chaseOrder.indexOf(character));
        const currentFootY = characterFootY(character);
        const bottom = animMode !== 'idle' && character === toadNode
            ? Math.min(currentFootY, character.restFootY) : currentFootY;
        character.position[1] = standingY - bottom + (character.jumpHeight || 0);
    }


    const roots=[environmentNode];
    for(const [mode,character] of [['yoshi',yoshiNode],['toad',toadNode],['bowserjr',bowserJrNode]])
        if(viewMode==='env'||viewMode==='all'||viewMode===mode)roots.push(character);
    renderWorld(roots, standingY);
    requestAnimationFrame(renderLoop);
}

// Shared renderer for the interactive world and the standalone trailer.
function renderWorld(roots, standingY) {
    const canvas = gl.canvas;
    gl.disableVertexAttribArray(shaderProgram.aNormal);
    gl.viewport(0,0,canvas.width,canvas.height);
    gl.useProgram(shaderProgram.program);
    gl.enableVertexAttribArray(shaderProgram.aPosition);gl.enableVertexAttribArray(shaderProgram.aNormal);
    gl.clearColor(0.26,0.59,0.94,1);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    drawSkyGradient();
    const aspect=canvas.width/(canvas.height||1);
    const fov=Math.min(Math.PI/2,2*Math.atan(Math.tan(Math.PI/8)/Math.min(1,aspect/1.55)));
    const projection=Mat4.perspective(fov,aspect,0.1,180);
    const eye=[camTarget[0]+camDist*Math.cos(camPitch)*Math.sin(camYaw),camTarget[1]+camDist*Math.sin(camPitch),camTarget[2]+camDist*Math.cos(camPitch)*Math.cos(camYaw)];
    gl.uniformMatrix4fv(shaderProgram.uProjectionMatrix,false,projection);
    gl.uniformMatrix4fv(shaderProgram.uViewMatrix,false,Mat4.lookAt(eye,camTarget,[0,1,0]));
    gl.uniformMatrix4fv(shaderProgram.uLightMatrix,false,sunShadow.matrix);
    gl.uniform3fv(shaderProgram.uCameraPos,eye);
    gl.uniform1f(shaderProgram.uGolden,lightingMode==='golden'?1:0);
    gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,sunShadow.texture);
    gl.uniform1i(shaderProgram.uShadowMap,0);gl.uniform1f(shaderProgram.uShadowTexel,1/sunShadow.size);
    gl.uniform1f(shaderProgram.uShadowEnabled,0);
    const characters = [yoshiNode, toadNode, bowserJrNode];
    const castsShadow = () => false;
    gl.uniform3fv(shaderProgram.uShadowLift,characters.map(c=>castsShadow(c)
        ? Math.max(0,characterFootY(c)+c.position[1]-standingY) : 0));
    const footprints=characters.map((c,i)=>castsShadow(c) ? [
        c.position[0],c.position[2]+0.10,standingY,
        [0.57,0.50,0.58][i]*c.animScale[0]
    ] : [0, 0, standingY, 0]);
    gl.uniform4fv(shaderProgram.uContactShadows,new Float32Array(footprints.flat()));
    const identity=Mat4.identity();for(const root of roots)root.draw(gl,shaderProgram,identity);
}

function setLightingMode(mode) {
    lightingMode=mode;
    document.querySelectorAll('[data-lighting]').forEach(button=>{
        const active=button.dataset.lighting===mode;
        button.classList.toggle('active',active);button.setAttribute('aria-pressed',active);
    });
}

// Sample the actual sole vertices through the complete hierarchy, including geometry transforms.
function characterFootY(root) {
    let lowest = Infinity;
    function visit(n, parent) {
        if (n !== root && !n.visible) return;
        let m = Mat4.translate(parent, n === root ? 0 : n.position[0] + n.animPos[0], n === root ? 0 : n.position[1] + n.animPos[1], n === root ? 0 : n.position[2] + n.animPos[2]);
        for (const [i, rotate] of [Mat4.rotateX,Mat4.rotateY,Mat4.rotateZ].entries()) m=rotate.call(Mat4,m,n.rotation[i]+n.animRot[i]);
        m=Mat4.rotateAxis(m,n.animAxis,n.animAxisAngle);
        m=Mat4.scale(m,...n.scale.map((v,i)=>v*n.animScale[i]));
        if(n.mesh && /sole|footellipsoid|brownshoe|boot|eggrollshell/i.test(n.name)) {
            let g=Mat4.translate(m,...n.geomOffset);
            g=Mat4.rotateX(g,n.geomRot[0]);g=Mat4.rotateY(g,n.geomRot[1]);g=Mat4.rotateZ(g,n.geomRot[2]);
            g=Mat4.scale(g,...n.geomScale);
            const p=n.mesh.cpuPositions;
            for(let i=0;i<p.length;i+=3)lowest=Math.min(lowest,g[1]*p[i]+g[5]*p[i+1]+g[9]*p[i+2]+g[13]);
        }
        n.children.forEach(c=>visit(c,m));
    }
    visit(root,Mat4.identity());
    if(!Number.isFinite(lowest)) throw new Error('No foot geometry found: '+root.name);
    return lowest;
}

let skyPipeline;
function drawSkyGradient() {
    if(!skyPipeline) {
        const p=gl.createProgram();
        gl.attachShader(p,compileShader(gl,gl.VERTEX_SHADER,'attribute vec2 aSky; varying float height; void main(){height=aSky.y*0.5+0.5;gl_Position=vec4(aSky,0.999,1.0);}'));
        gl.attachShader(p,compileShader(gl,gl.FRAGMENT_SHADER,'precision mediump float; varying float height; uniform float uGolden; void main(){vec3 low=mix(vec3(0.74,0.92,0.98),vec3(1.0,0.79,0.53),uGolden);vec3 high=mix(vec3(0.17,0.48,0.87),vec3(0.32,0.47,0.73),uGolden);gl_FragColor=vec4(mix(low,high,smoothstep(0.0,1.0,height)),1.0);}'));
        gl.linkProgram(p);
        if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(p));
        const b=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,b);
        gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,-1,1,1,-1,1,1]),gl.STATIC_DRAW);
        skyPipeline={program:p,buffer:b,attribute:gl.getAttribLocation(p,'aSky'),golden:gl.getUniformLocation(p,'uGolden')};
    }
    gl.useProgram(skyPipeline.program);gl.uniform1f(skyPipeline.golden,lightingMode==='golden'?1:0);gl.disable(gl.DEPTH_TEST);
    gl.disableVertexAttribArray(shaderProgram.aPosition);gl.disableVertexAttribArray(shaderProgram.aNormal);
    gl.bindBuffer(gl.ARRAY_BUFFER,skyPipeline.buffer);gl.enableVertexAttribArray(skyPipeline.attribute);
    gl.vertexAttribPointer(skyPipeline.attribute,2,gl.FLOAT,false,0,0);gl.drawArrays(gl.TRIANGLES,0,6);
    gl.disableVertexAttribArray(skyPipeline.attribute);gl.enable(gl.DEPTH_TEST);gl.useProgram(shaderProgram.program);
    gl.enableVertexAttribArray(shaderProgram.aPosition);gl.enableVertexAttribArray(shaderProgram.aNormal);
}

window.addEventListener("DOMContentLoaded", initWebGL);

