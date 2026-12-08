import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { AssetCache } from './cache.js';
import { buildCharacter, loadGLBCharacter, setExpression, updateFace, normalizeAppearance } from './characters.js';
import { samplePose, blendPose, applyPose, addTalkLayer } from './animation.js';
import { buildWorld, rebuildObject, applyTransform, LIGHTING, HANDHELD } from './worlds.js';
import { presetShot, keyframeShot } from './camera.js';
import { sceneAt, evaluateActor } from './timeline.js';

/** Returns null when WebGL2/WebGL is available, otherwise a readable reason. */
export function webglProblem() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return 'This browser or GPU does not provide WebGL, so the 3D studio cannot start. Enable hardware acceleration or try Chrome/Edge.';
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return null;
  } catch (e) {
    return 'WebGL check failed: ' + (e.message || e);
  }
}

/**
 * The BloxStash/BlockViral 3D engine. One instance per mounted viewport.
 * Owns exactly one requestAnimationFrame loop, which stop()/dispose() end.
 */
export class Engine3D extends EventTarget {
  constructor(container, options = {}) {
    super();
    if (!container) throw new Error('A 3D viewport container is required.');
    const problem = webglProblem();
    if (problem) throw new Error(problem);
    this.container = container;
    this.options = options;
    this.cache = new AssetCache();

    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    if (!this.renderer.getContext()) throw new Error('WebGL renderer failed to initialise.');
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.canvas = this.renderer.domElement;
    this.canvas.className = 'engine-canvas';
    container.appendChild(this.canvas);
    this.onContextLost = (e) => {
      e.preventDefault();
      this.dispatch('error', { message: 'The GPU dropped the WebGL context. Reload the page to restart the 3D studio.' });
      this.stop();
    };
    this.canvas.addEventListener('webglcontextlost', this.onContextLost);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#8ec9f5');
    this.scene.fog = new THREE.FogExp2('#dff1ff', 0.0035);

    this.editorCamera = new THREE.PerspectiveCamera(50, 1, 0.1, 1200);
    this.editorCamera.position.set(16, 12, 20);
    this.directorCamera = new THREE.PerspectiveCamera(45, 9 / 16, 0.1, 1200);
    this.viewMode = options.viewMode || 'edit'; // 'edit' | 'camera'

    this.hemi = new THREE.HemisphereLight('#ffffff', '#6b7a5a', 1.25);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight('#fff7e6', 2.6);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.03;
    const sc = this.sun.shadow.camera;
    sc.left = sc.bottom = -34;
    sc.right = sc.top = 34;
    sc.near = 1;
    sc.far = 140;
    this.scene.add(this.sun, this.sun.target);
    this.buildSky();

    this.controls = new OrbitControls(this.editorCamera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.target.set(0, 2, 0);
    this.controls.maxPolarAngle = Math.PI * 0.495;

    if (options.interactive !== false) {
      this.transform = new TransformControls(this.editorCamera, this.canvas);
      this.transform.setSize(0.9);
      this.transformHelper = this.transform.getHelper();
      this.scene.add(this.transformHelper);
      this.transform.addEventListener('dragging-changed', (e) => {
        this.controls.enabled = !e.value;
        if (!e.value) this.dispatch('transformend', { object: this.selected });
      });
      this.transform.addEventListener('objectChange', () => this.dispatch('transform', { object: this.selected }));
      this.selectionBox = new THREE.BoxHelper(undefined, 0xffd23f);
      this.selectionBox.visible = false;
      this.scene.add(this.selectionBox);
      this.bindPicking();
    }

    this.worldDesc = null;
    this.worldBuilt = null;
    this.cast = new Map(); // characterId → { root, key, appearance }
    this.propsBuilt = null;
    this.propsSceneId = null;
    this.selected = null;
    this.project = null;
    this.time = 0;
    this.lastEval = null;
    this.talkLevel = null; // (characterId, globalTime) → 0..1 (set by studio from real audio)
    this.worldResolver = null; // (environmentId) → world description
    this.running = false;
    this.raf = 0;
    this.clock = new THREE.Clock();
    this.onFrame = null;
    this.size = { w: 0, h: 0 };

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
  }

  dispatch(name, detail) {
    this.dispatchEvent(new CustomEvent(name, { detail }));
  }

  // ------------------------------------------------------------- sky / weather
  buildSky() {
    const starGeo = new THREE.BufferGeometry();
    const pts = new Float32Array(900 * 3);
    for (let i = 0; i < 900; i++) {
      const u = Math.random() * Math.PI * 2;
      const v = Math.random() * 0.45 * Math.PI;
      pts[i * 3] = Math.cos(u) * Math.cos(v) * 500;
      pts[i * 3 + 1] = Math.sin(v) * 500 + 20;
      pts[i * 3 + 2] = Math.sin(u) * Math.cos(v) * 500;
    }
    starGeo.setAttribute('position', new THREE.BufferAttribute(pts, 3));
    this.stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0xffffff, size: 1.6, sizeAttenuation: false, fog: false }));
    this.stars.visible = false;
    this.scene.add(this.stars);

    const snowGeo = new THREE.BufferGeometry();
    const sp = new Float32Array(1600 * 3);
    for (let i = 0; i < 1600; i++) {
      sp[i * 3] = (Math.random() - 0.5) * 80;
      sp[i * 3 + 1] = Math.random() * 30;
      sp[i * 3 + 2] = (Math.random() - 0.5) * 80;
    }
    snowGeo.setAttribute('position', new THREE.BufferAttribute(sp, 3));
    this.snowBase = sp.slice();
    this.snow = new THREE.Points(snowGeo, new THREE.PointsMaterial({ color: 0xffffff, size: 0.18 }));
    this.snow.visible = false;
    this.scene.add(this.snow);
  }

  applyLighting(name, weather, t = 0) {
    const L = LIGHTING[name] || LIGHTING.day;
    this.scene.background.set(L.sky);
    this.scene.fog.color.set(L.horizon);
    this.scene.fog.density = weather === 'fog' ? L.fog * 4 : L.fog;
    this.hemi.color.set(L.horizon);
    this.hemi.groundColor.set(L.ground);
    this.hemi.intensity = L.amb;
    this.sun.color.set(L.sun);
    this.sun.intensity = L.sunI;
    this.stars.visible = name === 'night' || name === 'spooky';
    this.snow.visible = weather === 'snow';
    if (this.snow.visible) {
      const arr = this.snow.geometry.attributes.position.array;
      for (let i = 0; i < arr.length; i += 3) {
        arr[i] = this.snowBase[i] + Math.sin(t * 0.7 + i) * 0.6;
        arr[i + 1] = ((this.snowBase[i + 1] - t * 1.6) % 30 + 30) % 30;
      }
      this.snow.geometry.attributes.position.needsUpdate = true;
    }
    if (this.worldBuilt) this.worldBuilt.lamps.forEach((l) => (l.material.emissiveIntensity = L.lamps));
    this.currentLighting = name;
  }

  // ------------------------------------------------------------- world
  setWorld(worldDesc) {
    if (!worldDesc) return;
    if (this.worldDesc && this.worldDesc.id === worldDesc.id && this.worldDesc.updatedAt === worldDesc.updatedAt && this.worldBuilt) return;
    if (this.worldBuilt) {
      this.scene.remove(this.worldBuilt.group);
      this.worldBuilt.dispose();
    }
    if (this.selected?.userData.kind === 'worldObject') this.select(null);
    this.worldDesc = worldDesc;
    this.worldBuilt = buildWorld(worldDesc, this.cache);
    this.scene.add(this.worldBuilt.group);
    this.applyLighting(worldDesc.lighting?.time || 'day', worldDesc.lighting?.weather);
    this.dispatch('worldchange', { world: worldDesc });
  }

  /** Re-sync one world object from its edited descriptor. */
  updateWorldObject(desc) {
    if (!this.worldBuilt) return null;
    const existing = this.worldBuilt.objects.get(desc.id);
    const rebuildNeeded = !existing || existing.userData.paramsKey !== JSON.stringify([desc.kind, desc.color, desc.params]);
    let obj = existing;
    if (rebuildNeeded) {
      const wasSelected = this.selected === existing;
      obj = rebuildObject(this.worldBuilt, desc, this.cache);
      obj.userData.paramsKey = JSON.stringify([desc.kind, desc.color, desc.params]);
      if (wasSelected) this.select(obj);
    } else applyTransform(obj, desc);
    obj.updateMatrixWorld(true);
    this.worldBuilt.doors.forEach((d) => d.pivot.getWorldPosition(d.world));
    return obj;
  }

  removeWorldObject(id) {
    const obj = this.worldBuilt?.objects.get(id);
    if (!obj) return;
    if (this.selected === obj) this.select(null);
    obj.traverse((o) => o.isMesh && o.userData.ownGeometry && o.geometry.dispose());
    this.worldBuilt.group.remove(obj);
    this.worldBuilt.objects.delete(id);
    this.worldBuilt.doors = this.worldBuilt.doors.filter((d) => d.id !== id);
  }

  // ------------------------------------------------------------- characters
  /** Make sure every character in `list` has a built rig (rebuilt if its appearance changed). */
  setCast(list) {
    const wanted = new Set();
    for (const raw of list) {
      const app = normalizeAppearance(raw);
      wanted.add(app.id);
      const key = JSON.stringify(app);
      const have = this.cast.get(app.id);
      if (have && have.key === key) continue;
      if (have) this.removeCharacter(app.id);
      const root = buildCharacter(app, this.cache);
      root.visible = false;
      this.scene.add(root);
      const entry = { root, key, appearance: app };
      this.cast.set(app.id, entry);
      if (app.glbUrl) {
        loadGLBCharacter(app.glbUrl, app)
          .then((glbRoot) => {
            if (this.cast.get(app.id) !== entry) return;
            this.scene.remove(entry.root);
            glbRoot.visible = entry.root.visible;
            entry.root = glbRoot;
            this.scene.add(glbRoot);
            this.lastEval = null;
          })
          .catch((error) => this.dispatch('error', { message: `${app.name}: ${error.message}. Using the blocky body instead.` }));
      }
    }
    for (const id of [...this.cast.keys()]) if (!wanted.has(id)) this.removeCharacter(id);
    this.lastEval = null;
  }

  removeCharacter(id) {
    const entry = this.cast.get(id);
    if (!entry) return;
    if (this.selected === entry.root) this.select(null);
    this.scene.remove(entry.root);
    this.cast.delete(id);
  }

  // ------------------------------------------------------------- project evaluation
  setProject(project) {
    this.project = project;
    this.lastEval = null;
  }

  /** Pose the whole 3D scene for global time t. Deterministic. */
  evaluate(t) {
    const p = this.project;
    if (!p || !p.scenes?.length) return null;
    const at = sceneAt(p, t);
    if (!at) return null;
    const { scene, local, duration, index } = at;
    this.time = t;

    // World for this scene.
    const worldId = scene.environmentId || p.worldId;
    if (this.worldResolver && (!this.worldDesc || this.worldDesc.id !== worldId || this.worldDesc.updatedAt !== this.worldResolver(worldId)?.updatedAt)) {
      const w = this.worldResolver(worldId);
      if (w) this.setWorld(w);
    }

    // Scene props.
    if (this.propsSceneId !== scene.id + ':' + (scene.objectsRev || 0)) {
      if (this.propsBuilt) {
        this.scene.remove(this.propsBuilt.group);
        this.propsBuilt.dispose();
      }
      this.propsBuilt = buildWorld({ objects: scene.objects || [] }, this.cache);
      this.propsBuilt.group.name = 'Scene Props';
      this.propsBuilt.group.traverse((o) => {
        if (o.userData.kind === 'worldObject') o.userData.kind = 'prop';
      });
      this.scene.add(this.propsBuilt.group);
      this.propsSceneId = scene.id + ':' + (scene.objectsRev || 0);
    }
    // Reset prop parents (held props get re-attached below).
    this.propsBuilt.objects.forEach((obj, id) => {
      const d = (scene.objects || []).find((o) => o.id === id);
      if (obj.parent !== this.propsBuilt.group) this.propsBuilt.group.add(obj);
      if (d) applyTransform(obj, d);
    });

    // Lighting.
    const light = scene.lighting?.time || this.worldDesc?.lighting?.time || 'day';
    const weather = scene.lighting?.weather || this.worldDesc?.lighting?.weather;
    this.applyLighting(light, weather, t);

    // Doors closed by default.
    const doors = this.worldBuilt?.doors || [];
    doors.forEach((d) => (d.pivot.rotation.y = 0));

    // Characters.
    const inScene = new Set();
    const states = {};
    for (const actor of scene.characters || []) {
      const entry = this.cast.get(actor.characterId);
      if (!entry) continue;
      inScene.add(actor.characterId);
      const st = evaluateActor(actor, scene, local);
      states[actor.characterId] = st;
      const root = entry.root;
      root.visible = st.visible;
      root.position.set(st.x, 0, st.z);
      root.rotation.y = st.yaw;
      if (actor.expression) setExpression(root, actor.expression);
      if (root.userData.rig) {
        const cur = samplePose(st.clip, st.clipTime, st.clipDur);
        let pose = st.blend < 1 ? blendPose(samplePose(st.prevClip, st.prevTime, st.prevDur), cur, st.blend) : cur;
        const level = st.talk ? (this.talkLevel ? this.talkLevel(actor.characterId, t) : syntheticTalk(local)) : 0;
        if (st.talk && st.clip === 'idle') pose = addTalkLayer(pose, local, 1);
        applyPose(root, pose);
        updateFace(root, local, level, hashF(actor.characterId));
        if (st.holding && this.propsBuilt.objects.get(st.holding)) {
          const prop = this.propsBuilt.objects.get(st.holding);
          root.userData.rig.handR.add(prop);
          prop.position.set(0, -0.15, 0.25);
          prop.rotation.set(-Math.PI / 2, 0, 0);
          prop.scale.setScalar(1 / root.scale.x);
        }
      } else if (root.userData.glb) {
        const g = root.userData.glb;
        const clip = g.clips.find((c) => c.name.toLowerCase().includes(st.clip)) || g.clips.find((c) => /idle/i.test(c.name));
        g.mixer.stopAllAction();
        if (clip) {
          const action = g.mixer.clipAction(clip);
          action.play();
          action.time = st.clipTime % Math.max(0.01, clip.duration);
          g.mixer.update(0);
        }
      }
      // Doors open when a character uses them.
      for (const ev of st.doorEvents) {
        const door = ev.door ? doors.find((d) => d.id === ev.door) : nearestDoor(doors, ev.at);
        if (!door) continue;
        const k = (local - ev.start) / ev.dur;
        const open = ev.clip === 'opendoor' ? smoothstep(k / 0.5) * (1 - smoothstep((k - 2.2) / 0.4)) : smoothstep((k - 0.55) / 0.25) * (1 - smoothstep((k - 1.6) / 0.3));
        door.pivot.rotation.y = Math.max(door.pivot.rotation.y, open * 1.6);
      }
    }
    this.cast.forEach((entry, id) => {
      if (!inScene.has(id)) entry.root.visible = false;
    });

    // Director camera.
    const shot = this.computeShot(scene, local, duration, states);
    this.directorCamera.position.copy(shot.pos);
    this.directorCamera.lookAt(shot.target);
    this.directorCamera.fov = shot.fov;
    this.directorCamera.updateProjectionMatrix();
    this.focusShadows(shot.target);
    if (this.selectionBox?.visible && this.selected) this.selectionBox.setFromObject(this.selected);
    this.lastEval = { t, index, local, scene, states, shot };
    return this.lastEval;
  }

  computeShot(scene, local, duration, states) {
    const cam = scene.camera || {};
    if (Array.isArray(cam.keyframes) && cam.keyframes.length) {
      return keyframeShot([...cam.keyframes].sort((a, b) => a.t - b.t), local);
    }
    const ids = Object.keys(states).filter((id) => states[id].visible);
    const subjectId = cam.subject && states[cam.subject]?.visible ? cam.subject : ids.find((id) => states[id].talk) || ids[0];
    const otherId = ids.find((id) => id !== subjectId);
    const center = new THREE.Vector3();
    if (ids.length) {
      ids.forEach((id) => center.add(new THREE.Vector3(states[id].x, 0, states[id].z)));
      center.multiplyScalar(1 / ids.length);
    } else if (this.worldDesc?.locations?.length) {
      const l = this.worldDesc.locations[0];
      center.set(l.x, 0, l.z);
    }
    const S = (id) => (id ? { pos: new THREE.Vector3(states[id].x, 0, states[id].z), yaw: states[id].yaw } : null);
    const shot = presetShot(cam.preset || 'medium', { subject: S(subjectId), other: S(otherId), groupCenter: center, k: local / Math.max(0.1, duration), t: local }, cam.move || 'none');
    if (Number(cam.fov) > 0) shot.fov = Number(cam.fov);
    return shot;
  }

  focusShadows(target) {
    this.sun.target.position.copy(target);
    this.sun.position.copy(target).add(new THREE.Vector3(24, 40, 18));
    this.sun.target.updateMatrixWorld();
  }

  // ------------------------------------------------------------- selection / picking
  bindPicking() {
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    let down = null;
    this.onPointerDown = (e) => (down = { x: e.clientX, y: e.clientY });
    this.onPointerUp = (e) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
      if (this.transform?.dragging || this.viewMode !== 'edit') return;
      const rect = this.canvas.getBoundingClientRect();
      ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      ray.setFromCamera(ndc, this.editorCamera);
      const roots = [];
      this.cast.forEach((c) => c.root.visible && roots.push(c.root));
      if (this.propsBuilt) roots.push(this.propsBuilt.group);
      if (this.worldBuilt) roots.push(this.worldBuilt.group);
      const hits = ray.intersectObjects(roots, true);
      let picked = null;
      for (const h of hits) {
        let o = h.object;
        while (o && !['character', 'worldObject', 'prop'].includes(o.userData.kind)) o = o.parent;
        if (o && o.userData.objKind !== 'ground' && o.userData.objKind !== 'floor') {
          picked = o;
          break;
        }
      }
      this.select(picked);
    };
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
  }

  select(object) {
    this.selected = object || null;
    if (this.transform) {
      if (object && this.viewMode === 'edit') this.transform.attach(object);
      else this.transform.detach();
      this.selectionBox.visible = !!object;
      if (object) this.selectionBox.setFromObject(object);
    }
    this.dispatch('selectionchange', { object: this.selected });
  }

  setTransformMode(mode) {
    if (!this.transform) return;
    this.transform.setMode(mode);
    this.transform.showY = mode !== 'translate' || this.selected?.userData.kind !== 'character';
    if (mode === 'rotate') {
      this.transform.showX = false;
      this.transform.showZ = false;
    } else {
      this.transform.showX = true;
      this.transform.showZ = true;
    }
  }

  setViewMode(mode) {
    this.viewMode = mode === 'camera' ? 'camera' : 'edit';
    this.controls.enabled = this.viewMode === 'edit';
    if (this.transform) {
      if (this.viewMode === 'camera') this.transform.detach();
      else if (this.selected) this.transform.attach(this.selected);
      this.transformHelper.visible = this.viewMode === 'edit';
      this.selectionBox.visible = this.viewMode === 'edit' && !!this.selected;
    }
    this.resize();
  }

  frameObject(object) {
    const box = new THREE.Box3().setFromObject(object);
    const c = box.getCenter(new THREE.Vector3());
    const r = Math.max(3, box.getSize(new THREE.Vector3()).length());
    this.controls.target.copy(c);
    this.editorCamera.position.copy(c).add(new THREE.Vector3(r * 0.9, r * 0.6, r * 1.1));
  }

  /** Copy the current director framing into the editor camera. */
  editorFromDirector() {
    this.editorCamera.position.copy(this.directorCamera.position);
    const dir = new THREE.Vector3();
    this.directorCamera.getWorldDirection(dir);
    this.controls.target.copy(this.directorCamera.position).add(dir.multiplyScalar(8));
  }

  // ------------------------------------------------------------- render loop
  resize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (!w || !h || this.exporting) return;
    this.size = { w, h };
    this.renderer.setSize(w, h);
    this.editorCamera.aspect = w / h;
    this.editorCamera.updateProjectionMatrix();
    this.directorCamera.aspect = w / h;
    this.directorCamera.updateProjectionMatrix();
  }

  start() {
    if (this.running || this.disposed) return;
    this.running = true;
    this.clock.getDelta();
    const loop = () => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);
      const dt = Math.min(0.1, this.clock.getDelta());
      if (this.exporting) return; // export drives rendering itself
      try {
        this.onFrame?.(dt);
        if (this.viewMode === 'edit') this.controls.update();
        this.renderer.render(this.scene, this.viewMode === 'camera' ? this.directorCamera : this.editorCamera);
      } catch (error) {
        this.stop();
        this.dispatch('error', { message: 'Render loop stopped: ' + (error.message || error) });
        console.error(error);
      }
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  /** Render one exact frame at export resolution with the director camera. */
  renderExportFrame(t, width, height) {
    this.exporting = true;
    const helperVis = [this.transformHelper?.visible, this.selectionBox?.visible];
    if (this.transformHelper) this.transformHelper.visible = false;
    if (this.selectionBox) this.selectionBox.visible = false;
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(width, height, false);
    this.directorCamera.aspect = width / height;
    this.evaluate(t);
    this.directorCamera.aspect = width / height;
    this.directorCamera.updateProjectionMatrix();
    this.renderer.render(this.scene, this.directorCamera);
    if (this.transformHelper) this.transformHelper.visible = helperVis[0];
    if (this.selectionBox) this.selectionBox.visible = helperVis[1];
    return this.canvas;
  }

  /**
   * Render a frame, composite a 2D overlay canvas on top inside WebGL, and read
   * the RGBA pixels back (bottom-up rows) into `out`. Avoids slow 2D readback
   * and JPEG encoding when streaming raw frames to FFmpeg.
   */
  renderExportPixels(t, width, height, overlayCanvas, out) {
    this.renderExportFrame(t, width, height);
    if (overlayCanvas) {
      if (!this.overlayPass) {
        const tex = new THREE.CanvasTexture(overlayCanvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.minFilter = THREE.LinearFilter;
        tex.generateMipmaps = false;
        const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, premultipliedAlpha: false });
        const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
        quad.frustumCulled = false;
        const scene = new THREE.Scene();
        scene.add(quad);
        this.overlayPass = { tex, mat, quad, scene, camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), canvas: overlayCanvas };
      }
      const pass = this.overlayPass;
      if (pass.canvas !== overlayCanvas) {
        pass.tex.image = overlayCanvas;
        pass.canvas = overlayCanvas;
      }
      pass.tex.needsUpdate = true;
      const auto = this.renderer.autoClear;
      this.renderer.autoClear = false;
      this.renderer.render(pass.scene, pass.camera);
      this.renderer.autoClear = auto;
    }
    const gl = this.renderer.getContext();
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return out;
  }

  endExport() {
    this.exporting = false;
    if (this.overlayPass) {
      this.overlayPass.tex.dispose();
      this.overlayPass.mat.dispose();
      this.overlayPass.quad.geometry.dispose();
      this.overlayPass = null;
    }
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.canvas.style.width = '';
    this.canvas.style.height = '';
    this.resize();
  }

  /** PNG snapshot of the director camera (used for thumbnails). */
  snapshot(width = 1080, height = 1920) {
    this.renderExportFrame(this.time, width, height);
    const url = this.canvas.toDataURL('image/png');
    this.endExport();
    return url;
  }

  stats() {
    const info = this.renderer.info;
    return { calls: info.render.calls, triangles: info.render.triangles, geometries: info.memory.geometries, textures: info.memory.textures, cacheHits: this.cache.hits };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.resizeObserver.disconnect();
    if (this.onPointerDown) {
      this.canvas.removeEventListener('pointerdown', this.onPointerDown);
      this.canvas.removeEventListener('pointerup', this.onPointerUp);
    }
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.transform?.detach();
    this.transform?.dispose();
    this.controls.dispose();
    if (this.worldBuilt) this.worldBuilt.dispose();
    if (this.propsBuilt) this.propsBuilt.dispose();
    this.stars.geometry.dispose();
    this.stars.material.dispose();
    this.snow.geometry.dispose();
    this.snow.material.dispose();
    this.selectionBox?.geometry.dispose();
    this.selectionBox?.material.dispose();
    this.cache.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss?.();
    this.canvas.remove();
    this.cast.clear();
  }
}

function nearestDoor(doors, at) {
  let best = null;
  let bd = 6;
  for (const d of doors) {
    const dist = Math.hypot(d.world.x - at[0], d.world.z - at[1]);
    if (dist < bd) {
      bd = dist;
      best = d;
    }
  }
  return best;
}

function smoothstep(x) {
  return x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
}
function syntheticTalk(t) {
  return Math.abs(Math.sin(t * 11)) * (0.5 + 0.5 * Math.abs(Math.sin(t * 3.3)));
}
function hashF(s) {
  let h = 0;
  for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 1000;
  return h / 100;
}

export { HANDHELD };
