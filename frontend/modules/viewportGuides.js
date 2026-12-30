// ============================================================
// VIEWPORT GUIDES — 2D framing/composition SVG + 3D centerlines
// ============================================================
(function () {
    "use strict";

    const OVERLAY_ID = "poser3d-viewport-guides";
    const GROUP_NAME = "__Poser3DViewportGuides__";
    const SVG_NS = "http://www.w3.org/2000/svg";

    const state = {
        ruleOfThirds: false,
        crosshair: false,
        framingGate: false,
        mannequinCenterlines: false
    };

    const UI_BINDINGS = [
        { id: "btn-guide-thirds", key: "ruleOfThirds" },
        { id: "guide-rule-of-thirds", key: "ruleOfThirds" },
        { id: "guide-crosshair", key: "crosshair" },
        { id: "btn-guide-gate", key: "framingGate" },
        { id: "guide-framing-gate", key: "framingGate" },
        { id: "btn-guide-centerlines", key: "mannequinCenterlines" },
        { id: "guide-centerlines", key: "mannequinCenterlines" }
    ];

    let overlayEl = null;
    let svgEl = null;
    let mannequinCenterlinesGroup = null;
    let resizeBound = false;

    function getRendererRect() {
        const dom = typeof renderer !== "undefined" && renderer ? renderer.domElement : null;
        if (dom && typeof dom.getBoundingClientRect === "function") {
            const rect = dom.getBoundingClientRect();
            if (rect && rect.width > 0 && rect.height > 0) {
                return rect;
            }
        }
        return {
            left: 0,
            top: 0,
            width: window.innerWidth || 0,
            height: window.innerHeight || 0
        };
    }

    function getTargetAspect(rect) {
        const tw = typeof targetWidth !== "undefined" ? Number(targetWidth) : 0;
        const th = typeof targetHeight !== "undefined" ? Number(targetHeight) : 0;
        if (Number.isFinite(tw) && Number.isFinite(th) && tw > 0 && th > 0) {
            return tw / th;
        }
        if (rect.width > 0 && rect.height > 0) {
            return rect.width / rect.height;
        }
        return 16 / 9;
    }

    function computeGateRect(width, height, aspect) {
        if (width <= 0 || height <= 0 || !Number.isFinite(aspect) || aspect <= 0) {
            return { x: 0, y: 0, w: width, h: height };
        }
        const canvasAspect = width / height;
        let w = width;
        let h = height;
        if (canvasAspect > aspect) {
            h = height;
            w = h * aspect;
        } else {
            w = width;
            h = w / aspect;
        }
        return {
            x: (width - w) * 0.5,
            y: (height - h) * 0.5,
            w,
            h
        };
    }

    function ensureOverlay() {
        if (typeof document === "undefined" || !document.body) return null;
        if (!overlayEl) {
            overlayEl = document.getElementById(OVERLAY_ID);
        }
        if (!overlayEl) {
            overlayEl = document.createElement("div");
            overlayEl.id = OVERLAY_ID;
            overlayEl.style.position = "fixed";
            overlayEl.style.pointerEvents = "none";
            overlayEl.style.zIndex = "4";
            overlayEl.style.left = "0";
            overlayEl.style.top = "0";
            overlayEl.style.width = "0";
            overlayEl.style.height = "0";
            overlayEl.style.overflow = "hidden";
            overlayEl.style.display = "none";
            document.body.appendChild(overlayEl);
        }
        if (!svgEl) {
            svgEl = overlayEl.querySelector("svg");
            if (!svgEl) {
                svgEl = document.createElementNS(SVG_NS, "svg");
                svgEl.style.width = "100%";
                svgEl.style.height = "100%";
                svgEl.style.display = "block";
                overlayEl.appendChild(svgEl);
            }
        }
        if (!resizeBound && typeof window !== "undefined") {
            resizeBound = true;
            window.addEventListener("resize", () => update());
        }
        return overlayEl;
    }

    function svgNode(tag, attrs) {
        const el = document.createElementNS(SVG_NS, tag);
        for (const [k, v] of Object.entries(attrs)) {
            el.setAttribute(k, String(v));
        }
        return el;
    }

    function update2DOverlay() {
        const any2D = state.ruleOfThirds || state.crosshair || state.framingGate;
        const container = ensureOverlay();
        if (!container || !svgEl) return;

        if (!any2D) {
            container.style.display = "none";
            svgEl.replaceChildren();
            return;
        }

        const rect = getRendererRect();
        if (rect.width <= 0 || rect.height <= 0) {
            container.style.display = "none";
            return;
        }

        container.style.display = "block";
        container.style.left = `${rect.left}px`;
        container.style.top = `${rect.top}px`;
        container.style.width = `${rect.width}px`;
        container.style.height = `${rect.height}px`;
        svgEl.setAttribute("viewBox", `0 0 ${rect.width} ${rect.height}`);

        const aspect = getTargetAspect(rect);
        const gate = computeGateRect(rect.width, rect.height, aspect);
        const children = [];

        if (state.framingGate) {
            const maskFill = "rgba(0, 0, 0, 0.42)";
            if (gate.y > 0.5) {
                children.push(svgNode("rect", { x: 0, y: 0, width: rect.width, height: gate.y, fill: maskFill }));
                children.push(svgNode("rect", {
                    x: 0,
                    y: gate.y + gate.h,
                    width: rect.width,
                    height: Math.max(0, rect.height - (gate.y + gate.h)),
                    fill: maskFill
                }));
            }
            if (gate.x > 0.5) {
                children.push(svgNode("rect", { x: 0, y: gate.y, width: gate.x, height: gate.h, fill: maskFill }));
                children.push(svgNode("rect", {
                    x: gate.x + gate.w,
                    y: gate.y,
                    width: Math.max(0, rect.width - (gate.x + gate.w)),
                    height: gate.h,
                    fill: maskFill
                }));
            }
            children.push(svgNode("rect", {
                x: gate.x + 0.5,
                y: gate.y + 0.5,
                width: Math.max(0, gate.w - 1),
                height: Math.max(0, gate.h - 1),
                fill: "none",
                stroke: "rgba(255, 255, 255, 0.72)",
                "stroke-width": 1.25
            }));
        }

        if (state.ruleOfThirds) {
            const stroke = "rgba(255, 255, 255, 0.34)";
            for (const frac of [1 / 3, 2 / 3]) {
                const vx = gate.x + gate.w * frac;
                const hy = gate.y + gate.h * frac;
                children.push(svgNode("line", {
                    x1: vx, y1: gate.y, x2: vx, y2: gate.y + gate.h,
                    stroke, "stroke-width": 1, "stroke-dasharray": "4 4"
                }));
                children.push(svgNode("line", {
                    x1: gate.x, y1: hy, x2: gate.x + gate.w, y2: hy,
                    stroke, "stroke-width": 1, "stroke-dasharray": "4 4"
                }));
            }
        }

        if (state.crosshair) {
            const cx = gate.x + gate.w * 0.5;
            const cy = gate.y + gate.h * 0.5;
            const arm = Math.min(gate.w, gate.h) * 0.035;
            const gap = 4;
            const stroke = "rgba(56, 189, 248, 0.78)";
            children.push(svgNode("line", { x1: cx - arm - gap, y1: cy, x2: cx - gap, y2: cy, stroke, "stroke-width": 1.25 }));
            children.push(svgNode("line", { x1: cx + gap, y1: cy, x2: cx + arm + gap, y2: cy, stroke, "stroke-width": 1.25 }));
            children.push(svgNode("line", { x1: cx, y1: cy - arm - gap, x2: cx, y2: cy - gap, stroke, "stroke-width": 1.25 }));
            children.push(svgNode("line", { x1: cx, y1: cy + gap, x2: cx, y2: cy + arm + gap, stroke, "stroke-width": 1.25 }));
            children.push(svgNode("circle", { cx, cy, r: 2, fill: stroke }));
        }

        svgEl.replaceChildren(...children);
    }

    function clearGroup(group) {
        if (!group) return;
        while (group.children.length > 0) {
            const child = group.children[0];
            group.remove(child);
            if (child.geometry) child.geometry.dispose();
            if (child.material) {
                if (Array.isArray(child.material)) {
                    child.material.forEach((m) => m.dispose());
                } else {
                    child.material.dispose();
                }
            }
        }
    }

    function getOverlayGroup() {
        if (typeof THREE === "undefined") return null;
        if (!mannequinCenterlinesGroup) {
            mannequinCenterlinesGroup = new THREE.Group();
            mannequinCenterlinesGroup.name = GROUP_NAME;
            mannequinCenterlinesGroup.visible = false;
            mannequinCenterlinesGroup.userData.poser3dHelper = true;
        }
        if (typeof scene !== "undefined" && scene && mannequinCenterlinesGroup.parent !== scene) {
            scene.add(mannequinCenterlinesGroup);
        }
        return mannequinCenterlinesGroup;
    }

    function buildLine(p1, p2, color) {
        const geom = new THREE.BufferGeometry().setFromPoints([p1, p2]);
        const mat = new THREE.LineBasicMaterial({
            color,
            transparent: true,
            opacity: 0.85,
            depthTest: false
        });
        const line = new THREE.Line(geom, mat);
        line.renderOrder = 999;
        return line;
    }

    function findBoneWorldPos(root, names) {
        if (!root) return null;
        const pos = new THREE.Vector3();
        let found = null;
        root.traverse((obj) => {
            if (found || !obj.isBone) return;
            const lower = String(obj.name || "").toLowerCase();
            if (names.some((n) => lower === n || lower.endsWith(n))) {
                obj.getWorldPosition(pos);
                found = pos.clone();
            }
        });
        return found;
    }

    function update3DCenterlines() {
        const group = getOverlayGroup();
        if (!group) return;
        clearGroup(group);

        const targetRoot = typeof activeItem !== "undefined" && activeItem ? activeItem.root : null;
        if (!state.mannequinCenterlines || !targetRoot) {
            group.visible = false;
            return;
        }

        targetRoot.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(targetRoot);
        if (box.isEmpty()) {
            group.visible = false;
            return;
        }

        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const halfSpan = Math.max(size.x * 0.55, 0.25);

        const hipsPos = findBoneWorldPos(targetRoot, ["hips", "pelvis", "root_hips"]);
        const shoulderL = findBoneWorldPos(targetRoot, ["upperarm_l", "upper_arm_l", "shoulder_l", "clavicle_l"]);
        const shoulderR = findBoneWorldPos(targetRoot, ["upperarm_r", "upper_arm_r", "shoulder_r", "clavicle_r"]);

        const plumbX = hipsPos ? hipsPos.x : center.x;
        const plumbZ = hipsPos ? hipsPos.z : center.z;
        const hipY = hipsPos ? hipsPos.y : box.min.y + size.y * 0.52;
        const shoulderY = (shoulderL && shoulderR)
            ? (shoulderL.y + shoulderR.y) * 0.5
            : box.min.y + size.y * 0.82;

        // Vertical plumb centerline
        group.add(buildLine(
            new THREE.Vector3(plumbX, box.min.y - 0.03, plumbZ),
            new THREE.Vector3(plumbX, box.max.y + 0.05, plumbZ),
            0x38bdf8
        ));

        // Shoulder reference line
        if (shoulderL && shoulderR) {
            group.add(buildLine(shoulderL, shoulderR, 0xfbbf24));
        } else {
            group.add(buildLine(
                new THREE.Vector3(plumbX - halfSpan, shoulderY, plumbZ),
                new THREE.Vector3(plumbX + halfSpan, shoulderY, plumbZ),
                0xfbbf24
            ));
        }

        // Hip reference line
        group.add(buildLine(
            new THREE.Vector3(plumbX - halfSpan * 0.72, hipY, plumbZ),
            new THREE.Vector3(plumbX + halfSpan * 0.72, hipY, plumbZ),
            0x34d399
        ));

        group.visible = true;
    }

    function syncUI() {
        if (typeof document === "undefined") return;
        for (const binding of UI_BINDINGS) {
            const el = document.getElementById(binding.id);
            if (!el) continue;
            if (el.type === "checkbox") {
                el.checked = !!state[binding.key];
            } else {
                el.classList.toggle("active", !!state[binding.key]);
                el.setAttribute("aria-pressed", state[binding.key] ? "true" : "false");
            }
        }
    }

    function update() {
        update2DOverlay();
        update3DCenterlines();
        return getState();
    }

    function getState() {
        return {
            ruleOfThirds: !!state.ruleOfThirds,
            crosshair: !!state.crosshair,
            framingGate: !!state.framingGate,
            mannequinCenterlines: !!state.mannequinCenterlines
        };
    }

    function setGuide(name, enabled) {
        if (!Object.prototype.hasOwnProperty.call(state, name)) {
            return getState();
        }
        state[name] = !!enabled;
        update();
        syncUI();
        if (typeof window.Poser3DRequestRender === "function") {
            window.Poser3DRequestRender("viewport-guides");
        }
        return getState();
    }

    function toggleGuide(name) {
        if (!Object.prototype.hasOwnProperty.call(state, name)) {
            return getState();
        }
        return setGuide(name, !state[name]);
    }

    function setAll(patch) {
        if (!patch || typeof patch !== "object") return getState();
        for (const key of Object.keys(state)) {
            if (Object.prototype.hasOwnProperty.call(patch, key)) {
                state[key] = !!patch[key];
            }
        }
        update();
        syncUI();
        if (typeof window.Poser3DRequestRender === "function") {
            window.Poser3DRequestRender("viewport-guides");
        }
        return getState();
    }

    function bindUI() {
        if (typeof document === "undefined") return;
        for (const binding of UI_BINDINGS) {
            const el = document.getElementById(binding.id);
            if (!el || el.dataset.guideBound === "1") continue;
            el.dataset.guideBound = "1";
            if (el.type === "checkbox") {
                el.addEventListener("change", () => setGuide(binding.key, el.checked));
            } else {
                el.addEventListener("click", () => toggleGuide(binding.key));
            }
        }
        syncUI();
    }

    window.Poser3DViewportGuides = {
        getState,
        setGuide,
        toggleGuide,
        setAll,
        update,
        getOverlayGroup,
        bindUI
    };
})();
