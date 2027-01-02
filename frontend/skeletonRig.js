// ============================================================
// SKELETON RIG v3 — Detection, Visualization, and Pose Control
// Modular extension for 3D Poser
// ============================================================

(function () {
    "use strict";

    // ============================================================
    // MODULE STATE
    // ============================================================
    var skeletonBones = [];
    var selectedBone = null;
    var jointHelpers = [];
    var boneLines = [];
    var skeletonGroup = null;
    var transformCtrl = null;
    var isSkeletonActive = false;
    var currentModel = null;
    var isSkelVisualEnabled = true;
    var currentMode = "rotate";      // "rotate", "translate", "scale"
    var isDraggingGizmo = false;
    var gizmoDragChanged = false;
    var skinnedMeshes = [];          // SkinnedMesh objects found in the model
    var originalTransforms = {};     // Original bone pose {boneName: {pos, rot, scl}}
    var originalTransformsByRoot = new WeakMap();
    var isIKEnabled = false;         // Inverse kinematics state
    var isAnatomicalLimitsEnabled = false;
    var anatomicalLimitHitBones = new Set();
    var jointToBoneMap = new Map();
    var skeletonRaycaster = new THREE.Raycaster();
    var skeletonMouse = new THREE.Vector2();
    var jointSelectionDown = null;
    var skinPickCycle = null;
    var directPress = null;
    var directPlanePoint = new THREE.Vector3();
    var directTargetWorld = new THREE.Vector3();
    var poseHistoryGestureOwner = null;
    var poseHistoryGestureKind = null;

    function endPoseHistoryGesture(owner) {
        if (!poseHistoryGestureOwner || owner !== poseHistoryGestureOwner) return;
        if (window.Poser3DHistory && typeof window.Poser3DHistory.endBatch === "function") {
            window.Poser3DHistory.endBatch();
        }
        poseHistoryGestureOwner = null;
        poseHistoryGestureKind = null;
    }

    function beginPoseHistoryGesture(owner, kind) {
        if (!owner) return;
        if (owner === poseHistoryGestureOwner && kind === poseHistoryGestureKind) return;
        if (poseHistoryGestureOwner) endPoseHistoryGesture(poseHistoryGestureOwner);
        if (!window.Poser3DHistory || typeof window.Poser3DHistory.beginBatch !== "function") return;
        if (window.Poser3DHistory.beginBatch() === true) {
            poseHistoryGestureOwner = owner;
            poseHistoryGestureKind = kind;
        }
    }

    function scheduleEndPoseHistoryGesture(owner) {
        if (!poseHistoryGestureOwner || owner !== poseHistoryGestureOwner) return;
        setTimeout(function () { endPoseHistoryGesture(owner); }, 0);
    }

    function bindPoseHistoryGesture(input) {
        if (!input) return;
        input.addEventListener("pointerdown", function () { beginPoseHistoryGesture(input, "pointer"); });
        input.addEventListener("keydown", function () { beginPoseHistoryGesture(input, "key"); });
        input.addEventListener("keyup", function () { scheduleEndPoseHistoryGesture(input); });
        input.addEventListener("blur", function () { scheduleEndPoseHistoryGesture(input); });
    }

    window.addEventListener("pointerup", function () {
        if (poseHistoryGestureKind === "pointer") scheduleEndPoseHistoryGesture(poseHistoryGestureOwner);
    }, true);
    window.addEventListener("pointercancel", function () {
        if (poseHistoryGestureKind === "pointer") scheduleEndPoseHistoryGesture(poseHistoryGestureOwner);
    }, true);

    var selectedBone = null;           // Primary bone (for single-bone gizmo/UI)
    var selectedBoneB = null;          // Second selected bone (for pair linking)
    var selectedBonesGroup = [];       // Array of ALL currently selected bones (multi-selection)
    var isBoneLinkEnabled = false;       // Synchronize A→B transformations
    var isMirrorEnabled   = false;       // Mirror A→B
    var mirrorAxis        = "YZ";        // Axes negated in mirror mode (Blender L/R default)
    var uniformScale      = false;       // Uniform scale X=Y=Z
    var BONE_B_COLOR      = 0xa78bfa;    // Purple for bone B

    function activeObjectIsLocked() {
        return typeof activeItem !== "undefined" && activeItem && activeItem.locked === true;
    }

    function lockedObjectBlocked() {
        if (!activeObjectIsLocked()) return false;
        if (typeof showStatus === "function" && typeof activeItem !== "undefined" && activeItem) {
            showStatus(activeItem.name + " is locked", "error");
        }
        return true;
    }

    var currentModelName = "default";
    var savedPairs = {};             // {modelName: [{a, b}, ...]}
    var topZIndex = 100;

    // ============================================================
    // IK STATE
    // ============================================================
    var ikSolver      = null;        // THREE.CCDIKSolver instance
    var ikChains      = [];          // Array of detected IK chains
    var ikTargets     = [];          // Visual spheres dragged by the user
    var ikTargetGroup = null;        // Three.js Group containing the targets
    var ikDragTarget  = null;        // Target currently being dragged
    var ikDragPlane   = new THREE.Plane();
    var ikDragOffset  = new THREE.Vector3();
    var ikDragMouse   = new THREE.Vector2();

    var COLORS = {
        joint: 0xff8c00,
        jointSelected: 0x00ff88,
        jointLimit: 0xff3355,
        bone: 0x00e5ff,
        ikTarget: 0x00cfff
    };

    // ============================================================
    // MODULE 1 — SKELETON DETECTION
    // ============================================================

    function detectSkeleton(object3D) {
        var bones = [];
        var meshes = [];

        object3D.traverse(function (child) {
            if (child.isBone) {
                bones.push(child);
            }
            if (child.isSkinnedMesh) {
                meshes.push(child);
            }
        });

        skinnedMeshes = meshes;

        if (bones.length > 0) {
            console.log("[SkeletonRig] " + bones.length + " bones, " + meshes.length + " skinned meshes detected.");
        }
        return bones;
    }

    /**
     * Save the original pose (bind pose) of every bone so it can be reset later.
     * Also save boneInverse to ensure the skinning rest pose is correct.
     */
    function captureOriginalTransform(bone) {
        return {
            px: bone.position.x, py: bone.position.y, pz: bone.position.z,
            rx: bone.rotation.x, ry: bone.rotation.y, rz: bone.rotation.z,
            order: bone.rotation.order || "XYZ",
            sx: bone.scale.x,    sy: bone.scale.y,    sz: bone.scale.z
        };
    }

    function saveOriginalTransforms(bones, object3D) {
        var cached = object3D ? originalTransformsByRoot.get(object3D) : null;
        if (cached) {
            originalTransforms = cached;
        } else {
            originalTransforms = {};
            bones.forEach(function (bone) {
                originalTransforms[bone.uuid] = captureOriginalTransform(bone);
            });
            if (object3D) originalTransformsByRoot.set(object3D, originalTransforms);
        }
        // GLB inverse-bind matrices are authoritative; only refresh GPU matrices.
        skinnedMeshes.forEach(function (mesh) {
            if (mesh.skeleton) mesh.skeleton.update();
        });
    }

    function refreshOriginalTransforms(bones, object3D) {
        if (!object3D) return;
        var cached = originalTransformsByRoot.get(object3D) || {};
        var present = {};
        object3D.traverse(function (object) {
            if (object.isBone) present[object.uuid] = true;
        });
        Object.keys(cached).forEach(function (uuid) {
            if (!present[uuid]) delete cached[uuid];
        });
        bones.forEach(function (bone) {
            cached[bone.uuid] = captureOriginalTransform(bone);
        });
        originalTransformsByRoot.set(object3D, cached);
        if (currentModel === object3D) originalTransforms = cached;
    }

    // ============================================================
    // MODULE 2 — SKELETON VISUALIZATION
    // ============================================================

    function calculateJointRadius(object3D) {
        var box = new THREE.Box3().setFromObject(object3D);
        var size = box.getSize(new THREE.Vector3());
        var maxDim = Math.max(size.x, size.y, size.z);
        return Math.max(0.015, Math.min(0.08, maxDim * 0.015));
    }

    function createSkeletonVisualization(bones, object3D) {
        skeletonGroup = new THREE.Group();
        skeletonGroup.name = "__SkeletonRigOverlay__";
        skeletonGroup.renderOrder = 999;

        var jointRadius = calculateJointRadius(object3D);
        var jointGeometry = new THREE.SphereGeometry(jointRadius, 12, 12);
        var jointMaterial = new THREE.MeshBasicMaterial({
            color: COLORS.joint, transparent: true, opacity: 0.85, depthTest: false
        });

        bones.forEach(function (bone) {
            var sphere = new THREE.Mesh(jointGeometry.clone(), jointMaterial.clone());
            sphere.name = "__joint_" + bone.name;
            sphere.userData.isSkelJoint = true;
            sphere.userData.boneName = bone.name;

            var worldPos = new THREE.Vector3();
            bone.getWorldPosition(worldPos);
            sphere.position.copy(worldPos);

            skeletonGroup.add(sphere);
            jointHelpers.push(sphere);
            jointToBoneMap.set(sphere, bone);
        });

        var lineMaterial = new THREE.LineBasicMaterial({
            color: COLORS.bone, transparent: true, opacity: 0.6, depthTest: false
        });

        bones.forEach(function (bone) {
            if (bone.parent && bone.parent.isBone) {
                var geometry = new THREE.BufferGeometry();
                var positions = new Float32Array(6);
                geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
                var line = new THREE.Line(geometry, lineMaterial.clone());
                line.userData.childBone = bone;
                line.userData.parentBone = bone.parent;
                line.frustumCulled = false;
                skeletonGroup.add(line);
                boneLines.push(line);
            }
        });

        skeletonGroup.visible = isSkelVisualEnabled;
        scene.add(skeletonGroup);
        isSkeletonActive = true;

        showSkeletonBadge(bones.length);
        createBoneControlPanel();
    }

    function clearSkeletonVisualization() {
        disposeIK();
        if (transformCtrl) transformCtrl.detach();
        if (skeletonGroup) {
            scene.remove(skeletonGroup);
            skeletonGroup.traverse(function (child) {
                if (child.geometry) child.geometry.dispose();
                if (child.material) child.material.dispose();
            });
            skeletonGroup = null;
        }
        jointHelpers = [];
        boneLines = [];
        jointToBoneMap.clear();
        selectedBone       = null;
        selectedBoneB      = null;
        selectedBonesGroup = [];
        skeletonBones      = [];
        currentModel       = null;
        currentModelName   = "default";
        isBoneLinkEnabled  = false;
        isMirrorEnabled    = false;
        uniformScale       = false;
        isSkeletonActive   = false;
        isIKEnabled        = false;
        skinnedMeshes      = [];
        originalTransforms = {};

        hideSkeletonBadge();
        hideBoneLabel();
        hideBoneControlPanel();
    }

    var skelWorldPos = new THREE.Vector3();
    var skelParentPos = new THREE.Vector3();

    function updateSkeletonVisualization() {
        if (!isSkeletonActive || !skeletonGroup || document.hidden) return;

        if (isSkelVisualEnabled && skeletonGroup.visible) {
            var worldPos = skelWorldPos;
            var parentPos = skelParentPos;

            // Update helper (sphere) positions to follow the bones
            jointHelpers.forEach(function (sphere) {
                var bone = jointToBoneMap.get(sphere);
                if (bone) {
                    bone.getWorldPosition(worldPos);
                    sphere.position.copy(worldPos);
                }
            });

            // Update the connection lines between bones
            boneLines.forEach(function (line) {
                var childBone = line.userData.childBone;
                var parentBone = line.userData.parentBone;
                if (childBone && parentBone) {
                    childBone.getWorldPosition(worldPos);
                    parentBone.getWorldPosition(parentPos);
                    var p = line.geometry.attributes.position.array;
                    if (p[0] !== parentPos.x || p[1] !== parentPos.y || p[2] !== parentPos.z ||
                        p[3] !== worldPos.x || p[4] !== worldPos.y || p[5] !== worldPos.z) {
                        p[0] = parentPos.x; p[1] = parentPos.y; p[2] = parentPos.z;
                        p[3] = worldPos.x;  p[4] = worldPos.y;  p[5] = worldPos.z;
                        line.geometry.attributes.position.needsUpdate = true;
                    }
                }
            });
        }

        // Sync sliders if a bone is selected and the gizmo is being dragged
        if (selectedBone && isDraggingGizmo) {
            updateSlidersFromBone();
        }

        // Synchronize the visual positions of IK targets
        syncIKTargets();

        refreshJointLimitFeedback();

        // Mesh deformation: update the skeleton in the render loop
        // This ensures the GPU receives updated boneMatrices every frame
        forceSkeletonUpdate();
    }

    // ============================================================
    // MODULE — MESH UPDATE (SKINNED MESH)
    // ============================================================

    /**
     * Make the real mesh deformation happen.
     * Must be called in the animation loop and whenever a bone changes.
     * The correct order is:
     *   1. updateMatrixWorld on the skeleton root
     *   2. skeleton.update()  → recompute bone matrices for the GPU
     */
    function forceSkeletonUpdate() {
        skinnedMeshes.forEach(function (mesh) {
            if (!mesh.skeleton) return;
            
            // 1. Propagate world matrices through the mesh scene graph
            //    This ensures parent-bone rotations reach child bones.
            if (mesh.parent) {
                mesh.parent.updateMatrixWorld(true);
            } else {
                mesh.updateMatrixWorld(true);
            }
 
            // 2. Update the boneMatrices sent to the skinning shader
            mesh.skeleton.update();
        });
    }

    function refreshJointLimitFeedback() {
        jointHelpers.forEach(function (sphere) {
            var bone = jointToBoneMap.get(sphere);
            if (!bone) return;
            if (isAnatomicalLimitsEnabled && anatomicalLimitHitBones.has(bone.uuid)) {
                sphere.material.color.setHex(COLORS.jointLimit);
            } else if (selectedBonesGroup.indexOf(bone) !== -1 || bone === selectedBone) {
                sphere.material.color.setHex(COLORS.jointSelected);
            } else if (bone === selectedBoneB) {
                sphere.material.color.setHex(BONE_B_COLOR);
            } else {
                sphere.material.color.setHex(COLORS.joint);
            }
        });
    }

    function applyAnatomicalLimits() {
        anatomicalLimitHitBones.clear();
        if (!isAnatomicalLimitsEnabled || typeof sceneRegistry === "undefined" || !Array.isArray(sceneRegistry)) {
            refreshJointLimitFeedback();
            return anatomicalLimitHitBones;
        }
        sceneRegistry.forEach(function (item) {
            if (!item || item.locked === true) return;
            var rig = item.humanoidRig;
            var adapter = rig && rig.adapter;
            if (!adapter || typeof adapter.clampSlotInCanonicalFrame !== "function") return;
            Object.keys(rig.frames || {}).forEach(function (slot) {
                var bone = rig.getBone(slot);
                if (!bone) return;
                adapter.clampSlotInCanonicalFrame(slot, bone);
            });
            item.root?.updateMatrixWorld?.(true);
            Object.keys(rig.frames || {}).forEach(function (slot) {
                var bone = rig.getBone(slot);
                if (bone && adapter.isSlotAtCanonicalLimit?.(slot, bone)) anatomicalLimitHitBones.add(bone.uuid);
            });
        });
        refreshJointLimitFeedback();
        return anatomicalLimitHitBones;
    }

    function setAnatomicalLimitsEnabled(enabled) {
        isAnatomicalLimitsEnabled = enabled === true;
        var anatomicalToggle = document.getElementById("anatomical-limits-toggle");
        if (anatomicalToggle) anatomicalToggle.checked = isAnatomicalLimitsEnabled;
        applyAnatomicalLimits();
        if (typeof showStatus === "function") {
            showStatus(isAnatomicalLimitsEnabled
                ? "Joint limits on — red joints are at an anatomical limit"
                : "Joint limits off");
        }
        if (typeof window.Poser3DSceneChanged === "function") window.Poser3DSceneChanged();
    }

    /**
     * Called after any manual slider/gizmo/reset change.
     * Propagate transformations through the bone hierarchy and deform the mesh.
     */
    function propagateBoneChange() {
        applyAnatomicalLimits();
        if (selectedBone) {
            // Propagate downward from the changed bone
            selectedBone.updateMatrixWorld(true);
            
            // Also apply to bone B when Link or Mirror is active
            if (isBoneLinkEnabled && selectedBoneB) {
                selectedBoneB.updateMatrixWorld(true);
            }
        }
        
        // Update all SkinnedMesh objects (mesh deformation)
        forceSkeletonUpdate();
        window.dispatchEvent(new CustomEvent("poser3d:bone-pose-changed"));
        if (typeof window.Poser3DSceneChanged === "function") {
            window.Poser3DSceneChanged();
        }
    }

    /**
     * Automatic skinning algorithm (auto-rig).
     * Bind a static mesh to a skeleton based on vertex proximity to bone segments.
     */
    function bindStaticMeshToSkeleton(mesh, bones) {
        if (!mesh || !bones || bones.length === 0) return;
        if (mesh.isSkinnedMesh) {
            console.warn("[SkeletonRig] Object is already a SkinnedMesh.");
            return;
        }

        console.log("[SkeletonRig] Starting auto-rig for: " + mesh.name);

        // Ensure the geometry is BufferGeometry
        var geometry = mesh.geometry;
        if (!geometry.isBufferGeometry) {
            console.error("[SkeletonRig] Only BufferGeometry is supported.");
            return;
        }

        var position = geometry.attributes.position;
        var vertexCount = position.count;
        var skinIndices = new Uint16Array(vertexCount * 4);
        var skinWeights = new Float32Array(vertexCount * 4);

        var v = new THREE.Vector3();
        var boneStart = new THREE.Vector3();
        var boneEnd = new THREE.Vector3();
        var line = new THREE.Line3();
        var closestPoint = new THREE.Vector3();

        // 1. Map bones to indices
        var boneToIndex = new Map();
        bones.forEach((b, idx) => boneToIndex.set(b, idx));

        // 2. Precompute bone segments in mesh local space
        var invMeshWorld = mesh.matrixWorld.clone().invert();
        var segments = bones.map(function(bone) {
            bone.getWorldPosition(boneStart);
            // If it has a child, the segment extends to the first child bone; otherwise it is a point.
            var childBone = bone.children.find(c => c.isBone);
            if (childBone) {
                childBone.getWorldPosition(boneEnd);
            } else {
                // If it is a tip, create a small segment in the parent direction
                boneEnd.copy(boneStart).add(new THREE.Vector3(0, 0.05, 0)); 
            }
            
            return {
                index: boneToIndex.get(bone),
                line: new THREE.Line3(boneStart.applyMatrix4(invMeshWorld), boneEnd.applyMatrix4(invMeshWorld))
            };
        });

        // 3. Process vertices (proximity)
        for (var i = 0; i < vertexCount; i++) {
            v.fromBufferAttribute(position, i);
            
            var minDist = Infinity;
            var bestBoneIdx = 0;

            for (var s = 0; s < segments.length; s++) {
                var seg = segments[s];
                seg.line.closestPointToPoint(v, true, closestPoint);
                var d = v.distanceToSquared(closestPoint);
                if (d < minDist) {
                    minDist = d;
                    bestBoneIdx = seg.index;
                }
            }

            // Assign 100% influence to the nearest bone (rigid skinning)
            // We may smooth across the four nearest bones in the future
            var idx4 = i * 4;
            skinIndices[idx4] = bestBoneIdx;
            skinWeights[idx4] = 1.0;
        }

        // 4. Apply attributes
        geometry.setAttribute('skinIndex', new THREE.BufferAttribute(skinIndices, 4));
        geometry.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeights, 4));

        // 5. Create SkinnedMesh
        var skinnedMesh = new THREE.SkinnedMesh(geometry, mesh.material);
        skinnedMesh.name = mesh.name + "_Rigged";
        skinnedMesh.position.copy(mesh.position);
        skinnedMesh.quaternion.copy(mesh.quaternion);
        skinnedMesh.scale.copy(mesh.scale);
        
        var skeleton = new THREE.Skeleton(bones);
        skinnedMesh.add(bones[0].root || bones[0]); // Add the skeleton root if necessary, or just bind
        skinnedMesh.bind(skeleton);

        // 6. Replace in the scene
        var parent = mesh.parent;
        if (parent) {
            parent.add(skinnedMesh);
            parent.remove(mesh);
        }

        // Update module references
        skinnedMeshes.push(skinnedMesh);
        if (typeof showStatus === "function") showStatus("Mesh bound successfully!");
        
        return skinnedMesh;
    }

    // ============================================================
    // MODULE — INVERSE KINEMATICS (IK) WITH CCDIKSolver
    // ============================================================

    /**
     * Normalized effector detection. Blender (.L/.R), Mixamo
     * (mixamorig:LeftHand), MakeHuman, VRoid/VRM, ReadyPlayerMe, and UE-style
     * names all collapse to separator-free lowercase names here.
     */
    function normalizedIKBoneName(name) {
        return String(name || "").toLowerCase().replace(/^mixamorig\d*:/, "").replace(/[\s_:\-.]/g, "");
    }

    function ikEffectorInfo(bone) {
        var n = normalizedIKBoneName(bone.name);
        var leftHand = n.endsWith("handl") || n.indexOf("lefthand") !== -1 || n.indexOf("lhand") !== -1 || n.endsWith("handleft");
        var rightHand = n.endsWith("handr") || n.indexOf("righthand") !== -1 || n.indexOf("rhand") !== -1 || n.endsWith("handright");
        var leftFoot = n.endsWith("footl") || n.indexOf("leftfoot") !== -1 || n.indexOf("lfoot") !== -1 || n.endsWith("footleft");
        var rightFoot = n.endsWith("footr") || n.indexOf("rightfoot") !== -1 || n.indexOf("rfoot") !== -1 || n.endsWith("footright");
        if (leftHand) return { label: "Left hand", chainLen: 3 };
        if (rightHand) return { label: "Right hand", chainLen: 3 };
        if (leftFoot) return { label: "Left foot", chainLen: 3 };
        if (rightFoot) return { label: "Right foot", chainLen: 3 };
        if (n === "head" || n.endsWith("chead") || n.endsWith("head01")) return { label: "Head", chainLen: 2 };
        return null;
    }

    /**
     * Automatically detect IK chains from bone names.
     * Return an array of {effectorBone, links[], label} objects.
     */
    function detectIKChains(bones) {
        var chains = [];
        var usedEffectors = new Set();

        bones.forEach(function(bone) {
            var info = ikEffectorInfo(bone);
            if (info && !usedEffectors.has(bone.uuid)) {
                // Build the chain by walking up the hierarchy
                var links = [];
                var curr = bone.parent;
                for (var i = 0; i < info.chainLen && curr && curr.isBone; i++) {
                    links.push(curr);
                    curr = curr.parent;
                }
                if (links.length > 0) {
                    chains.push({ effector: bone, links: links, label: info.label });
                    usedEffectors.add(bone.uuid);
                }
            }
        });
        return chains;
    }

    /**
     * Build the Three.js CCDIKSolver from the detected chains.
     * Create a visual target (blue sphere) for each chain.
     */
    function initIKSolver(bones) {
        // Clear previous IK state if present
        disposeIK();

        if (typeof THREE.CCDIKSolver === "undefined") {
            console.warn("[IK] CCDIKSolver unavailable.");
            return;
        }

        // At least one SkinnedMesh is required for the solver to work
        if (skinnedMeshes.length === 0) {
            console.warn("[IK] No SkinnedMesh found. IK disabled.");
            return;
        }

        var mesh = skinnedMeshes[0];
        var skeleton = mesh.skeleton;
        var boneNameToIdx = {};
        skeleton.bones.forEach(function(b, i) { boneNameToIdx[b.name] = i; });

        ikChains = detectIKChains(bones);
        if (ikChains.length === 0) {
            console.warn("[IK] No IK chain detected in bone names.");
            return;
        }

        ikTargetGroup = new THREE.Group();
        ikTargetGroup.name = "__IKTargets__";
        scene.add(ikTargetGroup);

        var targetGeo = new THREE.SphereGeometry(0.04, 12, 12);

        var iksConfig = [];
        ikChains.forEach(function(chain, ci) {
            var effIdx = boneNameToIdx[chain.effector.name];
            if (effIdx === undefined) return;

            // Create visual target (cyan-blue sphere)
            var targetMat = new THREE.MeshBasicMaterial({
                color: COLORS.ikTarget, transparent: true, opacity: 0.85, depthTest: false
            });
            var targetMesh = new THREE.Mesh(targetGeo.clone(), targetMat);
            targetMesh.name = "__ikTarget_" + ci + "__";
            targetMesh.userData.ikChainIdx = ci;
            targetMesh.renderOrder = 998;

            // Position at the current effector location
            chain.effector.getWorldPosition(targetMesh.position);
            ikTargetGroup.add(targetMesh);
            ikTargets.push(targetMesh);

            // Configure links for CCDIKSolver
            var links = chain.links.map(function(lb) {
                var idx = boneNameToIdx[lb.name];
                return { index: idx };
            }).filter(function(l) { return l.index !== undefined; });

            if (links.length > 0) {
                iksConfig.push({
                    target: ikTargets.length - 1,  // Index of the target bone in the skeleton
                    effector: effIdx,
                    links: links,
                    iteration: 10,
                    minAngle: 0.0,
                    maxAngle: 1.0
                });
            }
        });

        if (iksConfig.length === 0) {
            console.warn("[IK] No IK configuration built.");
            return;
        }

        // The solver works with skeleton bones, but targets must be bones in the skeleton
        // for targets. Since we use scene meshes as targets, we use our solveDynamicIK
        // integrated with the visual-target helper.
        // NOTE: CCDIKSolver requires targets to be bones in the skeleton;
        // because we use external Objects3D targets, we keep solveDynamicIK + visual targets.
        ikSolver = { chains: ikChains, targets: ikTargets, active: true };

        console.log("[IK] " + ikChains.length + " IK chains built: " +
            ikChains.map(function(c){ return c.label; }).join(", "));

        // Configure target dragging
        setupIKTargetDrag();
    }

    function disposeIK() {
        if (ikTargetGroup) {
            scene.remove(ikTargetGroup);
            ikTargetGroup.traverse(function(c) {
                if (c.geometry) c.geometry.dispose();
                if (c.material) c.material.dispose();
            });
            ikTargetGroup = null;
        }
        ikTargets = [];
        ikChains = [];
        ikSolver = null;
        ikDragTarget = null;
    }

    /**
     * Configure IK-target dragging with a dedicated raycaster.
     */
    function setupIKTargetDrag() {
        var raycaster = new THREE.Raycaster();
        var mouse = new THREE.Vector2();
        var isDragging = false;

        renderer.domElement.addEventListener("pointerdown", function(e) {
            if (!isIKEnabled || !isSkelVisualEnabled || !ikTargetGroup || e.button !== 0) return;

            mouse.x = ((e.clientX - renderer.domElement.getBoundingClientRect().left) / renderer.domElement.getBoundingClientRect().width) * 2 - 1;
            mouse.y = -((e.clientY - renderer.domElement.getBoundingClientRect().top) / renderer.domElement.getBoundingClientRect().height) * 2 + 1;

            raycaster.setFromCamera(mouse, camera);
            var hits = raycaster.intersectObjects(ikTargets, false);
            if (hits.length > 0) {
                ikDragTarget = hits[0].object;
                isDragging = true;
                var dragChain = ikChains[ikDragTarget.userData.ikChainIdx];
                if (dragChain && window.Poser3DIKHardening?.createPolePlaneStabilizer) {
                    dragChain.poleStabilizer = window.Poser3DIKHardening.createPolePlaneStabilizer();
                }
                isDraggingGizmo = true; // Disable orbit controls
                controls.enabled = false;

                // Drag plane at the current target depth
                ikDragPlane.setFromNormalAndCoplanarPoint(
                    camera.getWorldDirection(new THREE.Vector3()),
                    ikDragTarget.position
                );
                e.stopPropagation();
            }
        });

        renderer.domElement.addEventListener("pointermove", function(e) {
            if (!isDragging || !ikDragTarget) return;

            mouse.x = ((e.clientX - renderer.domElement.getBoundingClientRect().left) / renderer.domElement.getBoundingClientRect().width) * 2 - 1;
            mouse.y = -((e.clientY - renderer.domElement.getBoundingClientRect().top) / renderer.domElement.getBoundingClientRect().height) * 2 + 1;

            raycaster.setFromCamera(mouse, camera);
            var pt = new THREE.Vector3();
            if (raycaster.ray.intersectPlane(ikDragPlane, pt)) {
                ikDragTarget.position.copy(pt);

                // Solve IK for the corresponding chain
                var ci = ikDragTarget.userData.ikChainIdx;
                if (ci !== undefined && ikChains[ci]) {
                    solveDynamicIK(ikChains[ci].effector, pt, ikChains[ci].links.length, 12, {
                        poleStabilizer: ikChains[ci].poleStabilizer || null
                    });
                    propagateBoneChange();
                    updateSlidersFromBone();
                }
            }
        });

        window.addEventListener("pointerup", function() {
            if (isDragging) {
                isDragging = false;
                ikDragTarget = null;
                controls.enabled = true;
                isDraggingGizmo = false;
            }
        });
    }

    /**
     * Update IK-target positions in the loop (follow the bone when not dragging).
     */
    function syncIKTargets() {
        if (!isIKEnabled || !ikTargetGroup) return;
        ikChains.forEach(function(chain, ci) {
            var target = ikTargets[ci];
            if (target && target !== ikDragTarget) {
                // When not being dragged, the target follows the effector
                chain.effector.getWorldPosition(target.position);
            }
        });
    }

    /**
     * Enable or disable IK mode.
     */
    function setIKEnabled(state) {
        isIKEnabled = state;
        if (state) {
            if (ikChains.length === 0 && skeletonBones.length > 0) {
                initIKSolver(skeletonBones);
            }
            if (ikTargetGroup) ikTargetGroup.visible = true;
            if (transformCtrl) transformCtrl.setMode("translate");
            if (typeof showStatus === "function") {
                showStatus("IK active — " + ikChains.length + " target(s) detected");
            }

            // Show instructions to the user
            console.log("[IK] Drag the blue spheres to move the limbs.");
        } else {
            if (ikTargetGroup) ikTargetGroup.visible = false;
            if (transformCtrl && currentMode) transformCtrl.setMode(currentMode);
            if (typeof showStatus === "function") showStatus("IK disabled");
        }
    }

    function solveAnalyticDynamicIK(effectorBone, target, lowerBone, upperBone, solveOptions) {
        if (!effectorBone || !target || !lowerBone || !upperBone) return { ok: false, method: "analytic", error: Infinity };
        if (window.Poser3DIKHardening?.solveTwoBoneIK) {
            var hardenedOwner = sceneItemForBone(effectorBone);
            var hardenedRootPos = upperBone.getWorldPosition(new THREE.Vector3());
            var hardenedMidPos = lowerBone.getWorldPosition(new THREE.Vector3());
            var hardenedEndPos = effectorBone.getWorldPosition(new THREE.Vector3());
            var hardenedUpperLength = hardenedRootPos.distanceTo(hardenedMidPos);
            var hardenedLowerLength = hardenedMidPos.distanceTo(hardenedEndPos);
            var hardenedToTarget = target.clone().sub(hardenedRootPos);
            var hardenedRequestedDistance = hardenedToTarget.length();
            if (hardenedUpperLength >= 1e-7 && hardenedLowerLength >= 1e-7 && hardenedRequestedDistance >= 1e-8) {
                var dynamicPole = window.Poser3DIKHardening.currentPoleDirection(hardenedRootPos, hardenedMidPos, hardenedEndPos);
                var hardenedResult = window.Poser3DIKHardening.solveTwoBoneIK(
                    upperBone,
                    lowerBone,
                    effectorBone,
                    target,
                    dynamicPole,
                    {
                        humanoidRig: hardenedOwner?.humanoidRig || null,
                        updateRoot: hardenedOwner?.root || upperBone,
                        poleStabilizer: solveOptions?.poleStabilizer || null,
                        effectorWorldQuat: solveOptions?.effectorWorldQuat || null,
                        anatomicalLimits: solveOptions?.anatomicalLimits === true,
                        limitHitBones: solveOptions?.limitHitBones || null
                    }
                );
                effectorBone.updateMatrixWorld(true);
                hardenedEndPos = effectorBone.getWorldPosition(new THREE.Vector3());
                var hardenedSolvedDistance = THREE.MathUtils.clamp(
                    hardenedRequestedDistance,
                    Math.abs(hardenedUpperLength - hardenedLowerLength) + 1e-5,
                    hardenedUpperLength + hardenedLowerLength - 1e-5
                );
                return {
                    ok: hardenedResult.ok && hardenedResult.error < Math.max(0.002, hardenedSolvedDistance * 0.002),
                    method: "analytic",
                    error: hardenedResult.error,
                    target_error: hardenedEndPos.distanceTo(target),
                    clamped: Math.abs(hardenedSolvedDistance - hardenedRequestedDistance) > 1e-6,
                    reach: hardenedSolvedDistance,
                    canonical: hardenedResult.canonical
                };
            }
        }
        var rootPos = upperBone.getWorldPosition(new THREE.Vector3());
        var midPos = lowerBone.getWorldPosition(new THREE.Vector3());
        var endPos = effectorBone.getWorldPosition(new THREE.Vector3());
        var upperLength = rootPos.distanceTo(midPos);
        var lowerLength = midPos.distanceTo(endPos);
        var toTarget = target.clone().sub(rootPos);
        var requestedDistance = toTarget.length();
        if (upperLength < 1e-7 || lowerLength < 1e-7 || requestedDistance < 1e-8) {
            return { ok: false, method: "analytic", error: Infinity };
        }
        var direction = toTarget.clone().divideScalar(requestedDistance);
        var maxDistance = upperLength + lowerLength - 1e-5;
        var minDistance = Math.abs(upperLength - lowerLength) + 1e-5;
        var solvedDistance = THREE.MathUtils.clamp(requestedDistance, minDistance, maxDistance);
        var effectiveTarget = rootPos.clone().addScaledVector(direction, solvedDistance);

        // Preserve the current elbow/knee side as the dynamic pole. This keeps
        // repeated drags stable and avoids snapping through the straightened limb.
        var alongCurrent = midPos.clone().sub(rootPos).dot(direction);
        var pole = midPos.clone().sub(rootPos).addScaledVector(direction, -alongCurrent);
        var solved = solveTwoBoneIK(upperBone, lowerBone, effectorBone, effectiveTarget, pole);
        if (!solved) return { ok: false, method: "analytic", error: Infinity };
        effectorBone.updateMatrixWorld(true);
        endPos = effectorBone.getWorldPosition(new THREE.Vector3());
        var error = endPos.distanceTo(effectiveTarget);
        return {
            ok: error < Math.max(0.002, solvedDistance * 0.002),
            method: "analytic",
            error: error,
            target_error: endPos.distanceTo(target),
            clamped: Math.abs(solvedDistance - requestedDistance) > 1e-6,
            reach: solvedDistance
        };
    }

    function solveDynamicIK(effectorBone, targetPosition, chainLength, iterations, solveOptions) {
        if (!effectorBone || !effectorBone.parent) return { ok: false, method: "none", error: Infinity };
        
        chainLength = chainLength || 2;
        iterations = iterations || 5;

        var chain = [];
        var curr = effectorBone.parent;
        for (var i = 0; i < chainLength; i++) {
            if (!curr || !curr.isBone) break;
            chain.push(curr);
            curr = curr.parent;
        }
        if (chain.length === 0) return { ok: false, method: "none", error: Infinity };

        var target = targetPosition.clone ? targetPosition.clone() : new THREE.Vector3().fromArray(targetPosition);
        var rotationSnapshot = chain.map(function (bone) { return [bone, bone.quaternion.clone()]; });
        rotationSnapshot.push([effectorBone, effectorBone.quaternion.clone()]);
        var analyticResult = null;
        if (chain.length >= 2) {
            var analyticOptions = Object.assign({}, solveOptions || {}, {
                anatomicalLimits: isAnatomicalLimitsEnabled,
                limitHitBones: anatomicalLimitHitBones
            });
            analyticResult = solveAnalyticDynamicIK(effectorBone, target, chain[0], chain[1], analyticOptions);
            if (analyticResult.ok || (analyticOptions.anatomicalLimits && Number.isFinite(analyticResult.error))) return analyticResult;
            rotationSnapshot.forEach(function (entry) {
                entry[0].quaternion.copy(entry[1]);
                entry[0].updateMatrixWorld(true);
            });
        }

        var effectorPos = new THREE.Vector3();
        var jointPos = new THREE.Vector3();
        var vEffector = new THREE.Vector3();
        var vTarget = new THREE.Vector3();
        var axis = new THREE.Vector3();
        var q = new THREE.Quaternion();

        for (var itr = 0; itr < iterations; itr++) {
            for (var i = 0; i < chain.length; i++) {
                var joint = chain[i];
                joint.updateMatrixWorld(true);
                effectorBone.updateMatrixWorld(true);

                effectorPos.setFromMatrixPosition(effectorBone.matrixWorld);
                jointPos.setFromMatrixPosition(joint.matrixWorld);

                vEffector.subVectors(effectorPos, jointPos);
                vTarget.subVectors(target, jointPos);
                if (vEffector.lengthSq() < 1e-12 || vTarget.lengthSq() < 1e-12) continue;
                vEffector.normalize();
                vTarget.normalize();

                var angle = vEffector.angleTo(vTarget);
                if (angle > 0.0001) {
                    axis.crossVectors(vEffector, vTarget);
                    if (axis.lengthSq() < 1e-12) continue;
                    axis.normalize();
                    var invRot = joint.parent
                        ? joint.parent.matrixWorld.clone().extractRotation(joint.parent.matrixWorld).invert()
                        : new THREE.Matrix4();
                    axis.transformDirection(invRot);
                    if (axis.lengthSq() < 1e-12) continue;
                    axis.normalize();
                    var step = Math.min(angle, 0.5);
                    q.setFromAxisAngle(axis, step).normalize();
                    joint.quaternion.multiplyQuaternions(q, joint.quaternion).normalize();
                    joint.updateMatrixWorld(true);
                }
            }
        }
        if (isAnatomicalLimitsEnabled) {
            var limitOwner = sceneItemForBone(effectorBone);
            var limitRig = limitOwner && limitOwner.humanoidRig;
            var limitAdapter = limitRig && limitRig.adapter;
            if (limitAdapter && typeof limitAdapter.clampSlotInCanonicalFrame === "function") {
                var limitSlots = Object.keys(limitRig.frames || {});
                chain.concat([effectorBone]).forEach(function (bone) {
                    var slot = limitSlots.find(function (candidate) {
                        return limitRig.getBone(candidate) === bone;
                    });
                    if (!slot) return;
                    if (limitAdapter.clampSlotInCanonicalFrame(slot, bone)) anatomicalLimitHitBones.add(bone.uuid);
                });
                if (limitOwner.root && limitOwner.root.updateMatrixWorld) limitOwner.root.updateMatrixWorld(true);
            }
        }
        effectorBone.updateMatrixWorld(true);
        effectorPos.setFromMatrixPosition(effectorBone.matrixWorld);
        return {
            ok: effectorPos.distanceTo(target) < 0.01,
            method: analyticResult ? "iterative-fallback" : "iterative",
            error: effectorPos.distanceTo(target),
            analytic_error: analyticResult ? analyticResult.error : null
        };
    }

    function manualEffectorKey(effectorName) {
        var wanted = normalizedIKBoneName(effectorName);
        if (/^(lefthand|handl|leftwrist)$/.test(wanted)) return "left_wrist";
        if (/^(righthand|handr|rightwrist)$/.test(wanted)) return "right_wrist";
        if (/^(leftfoot|footl|leftankle)$/.test(wanted)) return "left_ankle";
        if (/^(rightfoot|footr|rightankle)$/.test(wanted)) return "right_ankle";
        return null;
    }

    function bonesUnderRoot(root) {
        var bones = [];
        if (!root || !root.traverse) return bones;
        root.traverse(function (child) { if (child.isBone) bones.push(child); });
        return bones;
    }

    function sceneItemForBone(bone) {
        if (!bone || typeof sceneRegistry === "undefined" || !Array.isArray(sceneRegistry)) return null;
        for (var itemIndex = 0; itemIndex < sceneRegistry.length; itemIndex++) {
            var root = sceneRegistry[itemIndex] && sceneRegistry[itemIndex].root;
            var cursor = bone;
            while (cursor) {
                if (cursor === root) return sceneRegistry[itemIndex];
                cursor = cursor.parent;
            }
        }
        return null;
    }

    function manualMappedEffector(effectorName, item) {
        var key = manualEffectorKey(effectorName);
        var mappedName = key && item && item.boneMap && item.boneMap[key];
        if (!mappedName) return null;
        return bonesUnderRoot(item.root).find(function (bone) { return bone.name === mappedName; }) || null;
    }

    function boneMatchesEffectorName(bone, wanted) {
        var normalized = normalizedIKBoneName(bone.name);
        var info = ikEffectorInfo(bone);
        if (!info) return false;
        if (info.label === "Left hand" && /^(lefthand|handl|leftwrist)$/.test(wanted)) return true;
        if (info.label === "Right hand" && /^(righthand|handr|rightwrist)$/.test(wanted)) return true;
        if (info.label === "Left foot" && /^(leftfoot|footl|leftankle)$/.test(wanted)) return true;
        if (info.label === "Right foot" && /^(rightfoot|footr|rightankle)$/.test(wanted)) return true;
        return normalized === wanted;
    }

    function namedEffectorInBones(bones, effectorName) {
        var wanted = normalizedIKBoneName(effectorName);
        return bones.find(function (bone) { return boneMatchesEffectorName(bone, wanted); }) || null;
    }

    function solveIKTarget(effectorName, targetPosition, options) {
        options = options || {};
        var wanted = normalizedIKBoneName(effectorName);
        var effector = null;
        var ownerItem = null;

        if (options.itemId && typeof sceneRegistry !== "undefined" && Array.isArray(sceneRegistry)) {
            ownerItem = sceneRegistry.find(function (item) { return String(item.id) === String(options.itemId); }) || null;
            if (!ownerItem) return { ok: false, method: "none", error: Infinity, reason: "object-not-found" };
            effector = manualMappedEffector(effectorName, ownerItem);
            if (!effector) {
                effector = namedEffectorInBones(bonesUnderRoot(ownerItem.root), effectorName);
            }
        } else {
            if (typeof activeItem !== "undefined" && activeItem) {
                effector = manualMappedEffector(effectorName, activeItem);
                if (effector) ownerItem = activeItem;
            }

            if (!effector) {
                effector = namedEffectorInBones(skeletonBones, effectorName);
            }

            if (!effector && typeof sceneRegistry !== "undefined" && Array.isArray(sceneRegistry)) {
                var matches = [];
                sceneRegistry.forEach(function (item) {
                    var mapped = manualMappedEffector(effectorName, item);
                    if (mapped) matches.push({ item: item, bone: mapped });
                });
                if (matches.length === 1) {
                    effector = matches[0].bone;
                    ownerItem = matches[0].item;
                }
            }
        }

        if (!effector) return { ok: false, method: "none", error: Infinity, reason: "effector-not-found" };
        ownerItem = ownerItem || sceneItemForBone(effector);
        if (ownerItem && ownerItem.locked) {
            return { ok: false, method: "none", error: Infinity, reason: "object-locked", bone: effector.name };
        }

        var info = ikEffectorInfo(effector);
        if (!info && manualEffectorKey(effectorName)) {
            info = { label: manualEffectorKey(effectorName).indexOf("wrist") !== -1 ? "manual hand" : "manual foot", chainLen: 3 };
        }
        var target = Array.isArray(targetPosition) ? new THREE.Vector3().fromArray(targetPosition) : targetPosition.clone();
        var solved = solveDynamicIK(effector, target, info ? info.chainLen : 2, (options && options.iterations) || 16);
        propagateBoneChange();
        syncIKTargets();
        updateSlidersFromBone();
        if (typeof window.Poser3DSceneChanged === "function") window.Poser3DSceneChanged();
        solved.bone = effector.name;
        return solved;
    }


    // ============================================================
    // MODULE 3 — BONE SELECTION
    // ============================================================

    function handleJointSelection(event) {
        if (!isSkeletonActive || jointHelpers.length === 0) return false;
        if (!isSkelVisualEnabled) return false;

        var rect = renderer.domElement.getBoundingClientRect();
        skeletonMouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        skeletonMouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

        skeletonRaycaster.setFromCamera(skeletonMouse, camera);
        var intersects = skeletonRaycaster.intersectObjects(jointHelpers, false);

        if (intersects.length > 0) {
            var hitSphere = intersects[0].object;
            var bone = jointToBoneMap.get(hitSphere);
            if (bone) {
                if (event.shiftKey) {
                    toggleBoneSelection(bone, hitSphere);
                } else {
                    selectBone(bone, hitSphere);
                }
                return true;
            }
        }
        return false;
    }

    function skinSelectionTargets() {
        if (!window.Poser3DSkinSelection || typeof sceneRegistry === "undefined") return [];
        return sceneRegistry
            .filter(function (item) {
                return item && item.root && item.humanoidRig && item.locked !== true;
            })
            .map(function (item) {
                return {
                    id: item.id,
                    item: item,
                    root: item.root,
                    humanoidRig: item.humanoidRig
                };
            });
    }

    function skinPickKey(results) {
        return results.map(function (result) {
            return result.target.id + ":" + result.bone.uuid;
        }).join("|");
    }

    function skinResultsForEvent(event) {
        if (!window.Poser3DSkinSelection) return [];

        var rect = renderer.domElement.getBoundingClientRect();
        skeletonMouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        skeletonMouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
        skeletonRaycaster.setFromCamera(skeletonMouse, camera);
        return window.Poser3DSkinSelection.pickAllBonesBySkinWeights(skeletonRaycaster, skinSelectionTargets());
    }

    function handleSkinSelection(event) {
        var results = skinResultsForEvent(event);
        if (!results.length) {
            skinPickCycle = null;
            return false;
        }

        var key = skinPickKey(results);
        var index = 0;
        if (!event.shiftKey && skinPickCycle && skinPickCycle.key === key &&
                Math.hypot(event.clientX - skinPickCycle.x, event.clientY - skinPickCycle.y) <= 5) {
            index = (skinPickCycle.index + 1) % results.length;
        }

        var chosen = results[index];
        skinPickCycle = {
            key: key,
            index: index,
            x: event.clientX,
            y: event.clientY
        };

        var bone = chosen.bone;
        if (!bone || !bone.isBone) return false;
        var item = chosen.target.item;
        if (item && typeof activeItem !== "undefined" && item !== activeItem && typeof setActiveItem === "function") {
            setActiveItem(item);
        }
        if (item && item.locked === true) return false;

        if (event.shiftKey) {
            toggleBoneSelection(bone, null);
        } else {
            selectBone(bone, null);
        }
        return true;
    }


    function ikTargetBlocksDirectPress() {
        if (!isIKEnabled || !ikTargets.length) return false;
        return skeletonRaycaster.intersectObjects(ikTargets, false).length > 0;
    }

    function transformGizmoBlocksDirectPress() {
        if (!transformCtrl || !transformCtrl.enabled || !transformCtrl.visible || !transformCtrl.object) return false;
        var picker = transformCtrl._gizmo && transformCtrl._gizmo.picker && transformCtrl._gizmo.picker[transformCtrl.mode];
        if (!picker) return false;
        return skeletonRaycaster.intersectObject(picker, true).some(function (hit) {
            return hit.object.visible;
        });
    }

    function beginDirectPress(event) {
        if (!window.Poser3DDirectPose || event.shiftKey) return null;
        if ((isDraggingGizmo || (transformCtrl && transformCtrl.dragging)) || ikDragTarget) return null;

        var results = skinResultsForEvent(event);
        if (!results.length || ikTargetBlocksDirectPress() || transformGizmoBlocksDirectPress()) return null;
        var chosen = results[0];
        var bone = chosen.bone;
        var item = chosen.target.item;
        var rig = chosen.target.humanoidRig;
        if (!bone || !bone.isBone || !item || item.locked === true || !rig) return null;

        var descriptor = window.Poser3DDirectPose.resolveChain(rig, bone);
        if (!descriptor) return null;
        var startTargetWorld = new THREE.Vector3();
        var anchorWorld = new THREE.Vector3();
        if (!window.Poser3DDirectPose.computeTargetAndAnchor(rig, descriptor, startTargetWorld, anchorWorld)) {
            return null;
        }

        var dragPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(
            camera.getWorldDirection(new THREE.Vector3()).normalize(),
            startTargetWorld
        );
        var grabOffsetWorld = new THREE.Vector3();
        if (skeletonRaycaster.ray.intersectPlane(dragPlane, directPlanePoint)) {
            grabOffsetWorld.copy(startTargetWorld).sub(directPlanePoint);
        }

        var poseSnapshot = window.Poser3DDirectPose.capturePose(item.root);
        var historyBatching = false;
        if (window.Poser3DHistory && typeof window.Poser3DHistory.beginBatch === "function") {
            historyBatching = window.Poser3DHistory.beginBatch() === true;
        }
        if (item !== activeItem && typeof setActiveItem === "function") setActiveItem(item);
        if (bone !== selectedBone) selectBone(bone, null);
        var transformWasEnabled = transformCtrl ? transformCtrl.enabled : false;
        if (transformCtrl) transformCtrl.enabled = false;
        controls.enabled = false;
        renderer.domElement.setPointerCapture?.(event.pointerId);
        return {
            pointerId: event.pointerId,
            startClientX: event.clientX,
            startClientY: event.clientY,
            active: false,
            changed: false,
            item,
            root: item.root,
            humanoidRig: rig,
            descriptor,
            poseSnapshot,
            startTargetWorld,
            anchorWorld,
            dragPlane,
            grabOffsetWorld,
            historyBatching,
            transformWasEnabled
        };
    }

    function updateDirectPress(event) {
        if (!directPress || directPress.pointerId !== event.pointerId) return;
        if (!directPress.active &&
                Math.hypot(event.clientX - directPress.startClientX, event.clientY - directPress.startClientY) <= 4) {
            return;
        }
        directPress.active = true;
        skinPickCycle = null;

        var rect = renderer.domElement.getBoundingClientRect();
        skeletonMouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        skeletonMouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
        skeletonRaycaster.setFromCamera(skeletonMouse, camera);
        if (!skeletonRaycaster.ray.intersectPlane(directPress.dragPlane, directPlanePoint)) return;

        directTargetWorld.copy(directPlanePoint).add(directPress.grabOffsetWorld);
        var solved = window.Poser3DDirectPose.solveFrame(directPress, directTargetWorld, {
            mirrorMode: isMirrorEnabled
        });
        if (!solved) return;

        if (window.Poser3DConstraints && typeof window.Poser3DConstraints.apply === "function") {
            window.Poser3DConstraints.apply();
        }
        propagateBoneChange();
        updateSlidersFromBone();
        syncIKTargets();
        directPress.changed = true;
        event.preventDefault();
    }

    function finishDirectPress(event, cancelled) {
        if (!directPress) return false;
        var wasActive = directPress.active;
        if (cancelled && wasActive) {
            window.Poser3DDirectPose.restorePose(directPress.poseSnapshot);
            propagateBoneChange();
        }
        if (directPress.historyBatching && window.Poser3DHistory && typeof window.Poser3DHistory.endBatch === "function") {
            window.Poser3DHistory.endBatch();
        }
        try {
            renderer.domElement.releasePointerCapture?.(directPress.pointerId);
        } catch (error) {
            // Pointer capture may already be released by the browser.
        }
        if (!cancelled && directPress.changed && directPress.descriptor && directPress.descriptor.kind === "finger") {
            invalidateAdvancedHandBaselines();
        }
        if (transformCtrl && directPress.transformWasEnabled) transformCtrl.enabled = true;
        directPress = null;
        controls.enabled = true;
        return wasActive;
    }

    // ============================================================
    // SELECTION AND MULTI-SELECTION LOGIC
    // ============================================================

    function selectBone(bone, sphere) {
        // Find the sphere if it was not provided
        if (!sphere) {
            jointHelpers.forEach(function (jh) {
                if (jointToBoneMap.get(jh) === bone) sphere = jh;
            });
        }

        // Clear the previous selection
        deselectBone();

        selectedBone = bone;
        selectedBonesGroup = [bone];

        // Update color
        if (sphere) sphere.material.color.setHex(COLORS.jointSelected);

        // Attach TransformControls — always use the primary bone
        if (transformCtrl) {
            transformCtrl.attach(bone);
            transformCtrl.setMode(currentMode);
        }

        showBoneLabel(bone.name);
        showBoneControlPanel();
        updateSlidersFromBone();
        updateBoneSelector();
        
        // If group UI logic is active, update it too
        if (typeof updatePoseLibraryUI === "function") updatePoseLibraryUI();
    }

    function toggleBoneSelection(bone, sphere) {
        if (!sphere) {
            jointHelpers.forEach(function (jh) {
                if (jointToBoneMap.get(jh) === bone) sphere = jh;
            });
        }

        var idx = selectedBonesGroup.indexOf(bone);
        if (idx !== -1) {
            // Remove from selection
            selectedBonesGroup.splice(idx, 1);
            if (sphere) sphere.material.color.setHex(COLORS.joint);
            
            // If the primary bone was removed...
            if (bone === selectedBone) {
                selectedBone = selectedBonesGroup.length > 0 ? selectedBonesGroup[selectedBonesGroup.length - 1] : null;
                if (!selectedBone) {
                    deselectBone();
                    return;
                } else {
                    // Move the gizmo to the new primary bone
                    if (transformCtrl) transformCtrl.attach(selectedBone);
                    showBoneLabel(selectedBone.name);
                }
            }
        } else {
            // Add to selection
            selectedBonesGroup.push(bone);
            if (sphere) sphere.material.color.setHex(COLORS.jointSelected);
            
            // The newly clicked bone becomes the primary gizmo bone (for ease of use)
            selectedBone = bone;
            if (transformCtrl) transformCtrl.attach(bone);
            showBoneLabel(bone.name);
            showBoneControlPanel();
        }

        // Backward compatibility: pair linking (bone B)
        // Always use the last two selected bones in the array as A and B
        var sLen = selectedBonesGroup.length;
        if (sLen >= 2) {
            selectedBone = selectedBonesGroup[sLen - 1]; // Primary
            selectedBoneB = selectedBonesGroup[sLen - 2];
        } else {
            selectedBoneB = null;
        }

        updateSlidersFromBone();
        updateBoneSelector();
        if (typeof updatePoseLibraryUI === "function") updatePoseLibraryUI();
    }

    function deselectBone() {
        // Dim all selected-bone spheres
        selectedBonesGroup.forEach(function (b) {
            jointHelpers.forEach(function (jh) {
                if (jointToBoneMap.get(jh) === b) jh.material.color.setHex(COLORS.joint);
            });
        });
        
        selectedBonesGroup = [];
        selectedBone = null;
        selectedBoneB = null;

        isBoneLinkEnabled = false;
        isMirrorEnabled   = false;
        if (transformCtrl) transformCtrl.detach();
        hideBoneLabel();
        hideBoneControlPanel();
        if (typeof updatePoseLibraryUI === "function") updatePoseLibraryUI();
    }

    function selectBoneByName(boneName) {
        for (var i = 0; i < skeletonBones.length; i++) {
            if (skeletonBones[i].name === boneName) {
                selectBone(skeletonBones[i], null);
                return;
            }
        }
    }
    function selectBoneBByName(boneName) {
        for (var i = 0; i < skeletonBones.length; i++) {
            if (skeletonBones[i].name === boneName) {
                var bone = skeletonBones[i];
                if (!selectedBonesGroup.includes(bone)) {
                    selectedBonesGroup.push(bone);
                    jointHelpers.forEach(function (jh) {
                        if (jointToBoneMap.get(jh) === bone) jh.material.color.setHex(COLORS.jointSelected);
                    });
                }
                selectedBoneB = bone;
                updateBoneSelector();
                return;
            }
        }
    }

    // ============================================================
    // MODULE 4 — TransformControls
    // ============================================================

    function initTransformControls() {
        if (typeof THREE.TransformControls === "undefined") {
            console.warn("[SkeletonRig] TransformControls unavailable.");
            return;
        }

        transformCtrl = new THREE.TransformControls(camera, renderer.domElement);
        transformCtrl.setMode("rotate");
        transformCtrl.setSize(0.75);
        transformCtrl.setSpace("local");
        scene.add(transformCtrl);

        transformCtrl.addEventListener("mouseDown", function () {
            isDraggingGizmo = true;
            gizmoDragChanged = false;
            controls.enabled = false;
            beginPoseHistoryGesture(transformCtrl, "pointer");
        });

        transformCtrl.addEventListener("mouseUp", function () {
            isDraggingGizmo = false;
            controls.enabled = true;
            if (gizmoDragChanged && isAdvancedHandBone(selectedBone)) invalidateAdvancedHandBaselines();
            scheduleEndPoseHistoryGesture(transformCtrl);
        });

        transformCtrl.addEventListener("change", function () {
            if (isDraggingGizmo) gizmoDragChanged = true;
            if (selectedBone && isDraggingGizmo) {
                if (isIKEnabled && currentMode === "translate") {
                    // Try to recover the current translation requested by the gizmo
                    var targetPos = new THREE.Vector3();
                    selectedBone.getWorldPosition(targetPos);
                    
                    // IK: the target bone (for example, a hand) must not stretch (move away from its parent origin). 
                    // Revert local translation to the rest pose before solving.
                    var orig = originalTransforms[selectedBone.uuid];
                    if (orig) {
                        selectedBone.position.set(orig.px, orig.py, orig.pz);
                    } else {
                        selectedBone.position.set(0, 0, 0);
                    }
                    selectedBone.updateMatrixWorld(true);
                    
                    // Apply dynamic IK to the parents
                    solveDynamicIK(selectedBone, targetPos, 2, 8);
                }
                
                updateSlidersFromBone();
                propagateBoneChange();
            }
            if (typeof window.Poser3DSceneChanged === "function") window.Poser3DSceneChanged();
            window.dispatchEvent(new CustomEvent("poser3d:object-transform-changed"));
        });

        console.log("[SkeletonRig] TransformControls initialized.");
    }

    function setMode(mode) {
        currentMode = mode;
        if (transformCtrl) transformCtrl.setMode(mode);
        updateModeButtons();
        updateSlidersFromBone();
    }

    // ============================================================
    // MODULE 5 — EVENT SYSTEM
    // ============================================================

    function onSkeletonMouseDown(event) {
        if (event.button !== 0) return;
        
        // Block when UI elements are clicked
        if (event.target.closest(".dock, .scene-panel, .modal-overlay, .quickstart-overlay, .brand-chip, .skeleton-badge, .bone-label, .bone-control-panel, .camera-hud")) {
            return;
        }
        
        if (!isSkelVisualEnabled) return;

        // Joint helpers belong to the active rig, but surface picking can still
        // activate another rigged character (including when the active object is locked).
        var handled = false;
        if (isSkeletonActive && !activeObjectIsLocked()) handled = handleJointSelection(event);
        if (!handled) handled = handleSkinSelection(event);
        if (!handled && !event.shiftKey && !activeObjectIsLocked()) {
            // Clicking empty space without Shift deselects bone A (and hides the panel)
            deselectBone();
        }
    }

    function setupEventListeners() {
        renderer.domElement.addEventListener("pointerdown", function (event) {
            if (event.button !== 0) return;
            if (!isSkelVisualEnabled) {
                jointSelectionDown = null;
                directPress = null;
                return;
            }
            if (directPress) return;
            jointSelectionDown = {
                pointerId: event.pointerId,
                x: event.clientX,
                y: event.clientY
            };
            directPress = beginDirectPress(event);
        });

        renderer.domElement.addEventListener("pointermove", function (event) {
            updateDirectPress(event);
        });

        renderer.domElement.addEventListener("pointerup", function (event) {
            if (event.button !== 0) return;
            var directWasActive = finishDirectPress(event, false);
            var down = jointSelectionDown;
            jointSelectionDown = null;
            if (directWasActive) return;
            if (!down || down.pointerId !== event.pointerId) return;
            if (!isSkelVisualEnabled) return;
            if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4) return;
            if ((isDraggingGizmo && gizmoDragChanged) || ikDragTarget) return;
            onSkeletonMouseDown(event);
        });

        renderer.domElement.addEventListener("pointercancel", function (event) {
            finishDirectPress(event, true);
        });

        // Reset safeguard so the gizmo does not block selection
        window.addEventListener("pointerup", function() {
            isDraggingGizmo = false;
        });
    }

    // ============================================================
    // MODULE 6 — INTEGRATION
    // ============================================================

    function setupActiveItemTracking() {
        var lastActiveItem = null;

        function syncActiveItem() {
            if (typeof activeItem === "undefined") return;

            if (!activeItem || !activeItem.root) {
                if (lastActiveItem) clearSkeletonVisualization();
                lastActiveItem = null;
                return;
            }

            if (activeItem !== lastActiveItem) {
                lastActiveItem = activeItem;
                processModelForSkeleton(activeItem.root);
            }
        }

        window.addEventListener("poser3d:active-item-changed", syncActiveItem);
        window.addEventListener("poser3d:autorig-rig-changed", function (event) {
            if (typeof activeItem === "undefined" || event.detail?.item !== activeItem || !activeItem?.root) return;
            processModelForSkeleton(activeItem.root);
        });
        window.addEventListener("poser3d:object-lock-changed", function () {
            if (typeof activeItem === "undefined") return;
            if (!activeItem || !activeItem.root || activeObjectIsLocked()) {
                clearSkeletonVisualization();
                lastActiveItem = activeItem || null;
                return;
            }
            processModelForSkeleton(activeItem.root);
            lastActiveItem = activeItem;
        });
        syncActiveItem();
    }

    function processModelForSkeleton(object3D) {
        clearSkeletonVisualization();
        if (activeObjectIsLocked()) {
            console.log("[SkeletonRig] Active object is locked; rig editing disabled.");
            return;
        }
        var bones = detectSkeleton(object3D);
        if (bones.length > 0) {
            skeletonBones = bones;
            currentModel = object3D;
            currentModelName = object3D.name || "UnknownModel";
            saveOriginalTransforms(bones, object3D);
            createSkeletonVisualization(bones, object3D);
            if (!transformCtrl) initTransformControls();

            // Load saved pairs for this model
            loadSavedPairs();

            // Report whether the model supports deformation
            var hasSkinning = skinnedMeshes.length > 0;
            var msg = "Rig detected: " + bones.length + " bones";
            if (hasSkinning) {
                msg += " | " + skinnedMeshes.length + " skinned mesh(es) ✓";
            } else {
                msg += " | No skinning (static mesh)";
            }
            console.log("[SkeletonRig] " + msg);
            if (typeof showStatus === "function") showStatus(msg);
        }
    }

    function hookIntoClearScene() {
        var btn = document.getElementById("btn-confirm-clear");
        if (btn) {
            btn.addEventListener("click", function () {
                clearSkeletonVisualization();
                skeletonBones = [];
                currentModel = null;
                if (transformCtrl) transformCtrl.detach();
            });
        }
    }

    function hookIntoObjectRemoval() {
        var list = document.getElementById("scene-list");
        if (list) {
            list.addEventListener("click", function (event) {
                if (event.target.classList.contains("scene-item-remove")) {
                    setTimeout(function () {
                        if (currentModel && !currentModel.parent) {
                            clearSkeletonVisualization();
                            skeletonBones = [];
                            currentModel = null;
                        }
                    }, 100);
                }
            });
        }
    }

    // ============================================================
    // UI — Badge + Label
    // ============================================================

    function showSkeletonBadge(count) {
        var b = document.getElementById("skeleton-badge");
        if (!b) {
            b = document.createElement("div");
            b.id = "skeleton-badge";
            b.className = "skeleton-badge";
            document.body.appendChild(b);
        }
        
        b.innerHTML = 
            '<span class="skeleton-badge-icon">\uD83E\uDDB4</span>' +
            '<span class="skeleton-badge-text" title="Rig detected \u00B7 ' + count + ' bones">' + (isSkelVisualEnabled ? "Select a joint" : "Move object") + '</span>' +
            '<div class="skel-tabs">' +
                '<button class="skel-tab-btn skel-vis-btn" id="skel-tab-vis" data-mode="' + (isSkelVisualEnabled ? "editing" : "preview") + '" title="Switch between bone posing and whole-object placement.">' + (isSkelVisualEnabled ? "Move object" : "Edit pose") + '</button>' +
                '<button class="skel-tab-btn ' + (currentSkeletonTab === "bone" ? "active" : "") + '" id="skel-tab-bone" title="Bone control">\uD83E\uDDB4</button>' +
                '<button class="skel-tab-btn ' + (currentSkeletonTab === "pose" ? "active" : "") + '" id="skel-tab-pose" title="Pose library">\uD83D\uDCDA</button>' +
            '</div>';
            
        b.classList.add("active");

        // Event listeners
        var tVis  = document.getElementById("skel-tab-vis");
        var tBone = document.getElementById("skel-tab-bone");
        var tPose = document.getElementById("skel-tab-pose");
        
        if (tVis)  tVis.onclick  = function(e) { e.stopPropagation(); toggleSkelVisibility(); };
        if (tBone) tBone.onclick = function(e) { e.stopPropagation(); switchSkeletonTab("bone"); };
        if (tPose) tPose.onclick = function(e) { e.stopPropagation(); switchSkeletonTab("pose"); };
    }

    function syncPoseModeControls() {
        var badgeText = document.querySelector("#skeleton-badge .skeleton-badge-text");
        if (badgeText) badgeText.textContent = isSkelVisualEnabled ? "Select a joint" : "Move object";
        var btn = document.getElementById("skel-tab-vis");
        if (btn) {
            btn.innerHTML = isSkelVisualEnabled ? "Move object" : "Edit pose";
            btn.dataset.mode = isSkelVisualEnabled ? "editing" : "preview";
        }
    }

    function toggleSkelVisibility() {
        isSkelVisualEnabled = !isSkelVisualEnabled;
        if (skeletonGroup) skeletonGroup.visible = isSkelVisualEnabled;
        if (transformCtrl) {
            transformCtrl.visible = isSkelVisualEnabled && !!transformCtrl.object;
            transformCtrl.enabled = isSkelVisualEnabled;
        }
        if (ikTargetGroup) ikTargetGroup.visible = isSkelVisualEnabled && isIKEnabled;
        
        syncPoseModeControls();
        
        if (typeof showStatus === "function") 
            showStatus(isSkelVisualEnabled ? "Pose editing mode: select a joint to pose the character." : "Object move mode: drag the selected object on the ground. Hold Shift before dragging to adjust height.");
    }

    function compactEmbeddedChrome() {
        return window.matchMedia && window.matchMedia("(max-width: 760px), (max-height: 560px)").matches;
    }

    function collapseLensForCompactPanels() {
        if (!compactEmbeddedChrome()) return;
        var lensPanel = document.getElementById("lens-panel");
        if (lensPanel) lensPanel.classList.add("lens-panel--collapsed");
    }

    function switchSkeletonTab(tab) {
        currentSkeletonTab = tab;
        
        // Update badge buttons
        var btnBone = document.getElementById("skel-tab-bone");
        var btnPose = document.getElementById("skel-tab-pose");
        if (btnBone) btnBone.classList.toggle("active", tab === "bone");
        if (btnPose) btnPose.classList.toggle("active", tab === "pose");

        // Update panel visibility
        if (tab === "bone") {
            if (selectedBone || selectedBonesGroup.length > 0) showBoneControlPanel();
            var posePanel = document.getElementById("pose-library-panel");
            if (posePanel) posePanel.classList.remove("active");
        } else {
            updatePoseLibraryUI();
            var bonePanel = document.getElementById("bone-control-panel");
            if (bonePanel) bonePanel.classList.remove("active");
        }
    }

    function hideSkeletonBadge() {
        var b = document.getElementById("skeleton-badge");
        if (b) b.classList.remove("active");
    }

    function formatBoneName(name) {
        return name
            .replace(/^mixamorig:?/i, "")
            .replace(/_/g, " ")
            .replace(/([A-Z])/g, " $1")
            .trim();
    }

    function showBoneLabel(name) {
        var l = document.getElementById("bone-label");
        if (!l) {
            l = document.createElement("div");
            l.id = "bone-label";
            l.className = "bone-label";
            document.body.appendChild(l);
        }
        l.textContent = formatBoneName(name) || name;
        l.classList.add("active");
    }

    function hideBoneLabel() {
        var l = document.getElementById("bone-label");
        if (l) l.classList.remove("active");
    }

    // ============================================================
    // BONE CONTROL PANEL
    // ============================================================

    function syncMirrorAxisState() {
        var axisEl = document.getElementById("bcp-mirror-axis");
        if (!axisEl) return;
        axisEl.disabled = !isMirrorEnabled;
        axisEl.classList.toggle("enabled", isMirrorEnabled);
    }

    function createBoneControlPanel() {
        if (document.getElementById("bone-control-panel")) return;

        var panel = document.createElement("div");
        panel.id = "bone-control-panel";
        panel.className = "bone-control-panel";

        panel.innerHTML =
            // Header
            '<div class="bcp-header">' +
                '<span class="bcp-title">Bone control</span>' +
                '<span class="bcp-bone-name" id="bcp-bone-name">\u2014</span>' +
            '</div>' +

            // Bone A selector
            '<div class="bcp-selector-row">' +
                '<span class="bcp-bone-badge bcp-bone-badge-a">A</span>' +
                '<select class="bcp-bone-select" id="bcp-bone-select"></select>' +
                '<button class="bcp-save-pair-btn" id="bcp-save-pair-btn" title="Save the bone A + bone B pair for the current skeleton">\uD83D\uDCBE Save pair</button>' +
            '</div>' +
            
            // Saved-pair list
            '<div class="bcp-pairs-section" id="bcp-pairs-section" style="display:none;">' +
                '<div class="bcp-pairs-header">' +
                    '<span class="bcp-pairs-title">Saved pairs</span>' +
                '</div>' +
                '<div class="bcp-pairs-list" id="bcp-pairs-list"></div>' +
            '</div>' +

            // Bone B selector
            '<div class="bcp-selector-row">' +
                '<span class="bcp-bone-badge bcp-bone-badge-b">B</span>' +
                '<select class="bcp-bone-select bcp-bone-select-b" id="bcp-bone-select-b"><option value="">\u2014 None \u2014</option></select>' +
            '</div>' +

            // Link / Mirror row
            '<div class="bcp-link-row">' +
                '<button class="bcp-link-btn" id="bcp-link-btn">\uD83D\uDD13 Link: OFF</button>' +
                '<button class="bcp-mirror-btn" id="bcp-mirror-btn">\uD83D\uDD00 Mirror: OFF</button>' +
                '<select class="bcp-mirror-axis" id="bcp-mirror-axis" disabled>' +
                    '<option value="YZ">YZ</option>' +
                    '<option value="Y">Y</option>' +
                    '<option value="Z">Z</option>' +
                    '<option value="X">X</option>' +
                    '<option value="XY">XY</option>' +
                    '<option value="XZ">XZ</option>' +
                '</select>' +
            '</div>' +

            // Mode buttons
            '<div class="bcp-mode-row">' +
                '<button class="bcp-mode-btn active" id="bcp-mode-rotate" title="Rotate">' +
                    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21.5 2v6h-6"/><path d="M21.34 13.72A10 10 0 1 1 18.57 4.34L21.5 2"/></svg>' +
                    ' Rotate' +
                '</button>' +
                '<button class="bcp-mode-btn" id="bcp-mode-translate" title="Move">' +
                    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="5 9 2 12 5 15"/><polyline points="9 5 12 2 15 5"/><polyline points="15 19 12 22 9 19"/><polyline points="19 9 22 12 19 15"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="12" y1="2" x2="12" y2="22"/></svg>' +
                    ' Move' +
                '</button>' +
                '<button class="bcp-mode-btn" id="bcp-mode-scale" title="Scale">' +
                    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>' +
                    ' Scale' +
                '</button>' +
            '</div>' +

            // Uniform scale (visible only in Scale mode)
            '<div class="bcp-uniform-row" id="bcp-uniform-row">' +
                '<input type="checkbox" class="bcp-uniform-checkbox" id="bcp-uniform-scale">' +
                '<label class="bcp-uniform-label" for="bcp-uniform-scale">Uniform scale (X=Y=Z)</label>' +
            '</div>' +

            // Slider X
            '<div class="bcp-slider-group">' +
                '<div class="bcp-slider-header">' +
                    '<span class="bcp-axis bcp-axis-x">X</span>' +
                    '<span class="bcp-value" id="bcp-val-x">0.0\u00B0</span>' +
                '</div>' +
                '<input type="range" class="bcp-slider bcp-slider-x" id="bcp-slider-x" min="-180" max="180" step="0.5" value="0">' +
            '</div>' +

            // Slider Y
            '<div class="bcp-slider-group">' +
                '<div class="bcp-slider-header">' +
                    '<span class="bcp-axis bcp-axis-y">Y</span>' +
                    '<span class="bcp-value" id="bcp-val-y">0.0\u00B0</span>' +
                '</div>' +
                '<input type="range" class="bcp-slider bcp-slider-y" id="bcp-slider-y" min="-180" max="180" step="0.5" value="0">' +
            '</div>' +

            // Slider Z
            '<div class="bcp-slider-group">' +
                '<div class="bcp-slider-header">' +
                    '<span class="bcp-axis bcp-axis-z">Z</span>' +
                    '<span class="bcp-value" id="bcp-val-z">0.0\u00B0</span>' +
                '</div>' +
                '<input type="range" class="bcp-slider bcp-slider-z" id="bcp-slider-z" min="-180" max="180" step="0.5" value="0">' +
            '</div>' +

            // Action buttons
            '<div class="bcp-action-row">' +
                '<button class="bcp-reset-btn" id="bcp-reset-btn" title="Reset bone A">' +
                    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>' +
                    ' Reset A' +
                '</button>' +
                '<button class="bcp-reset-btn bcp-reset-b" id="bcp-reset-b-btn" title="Reset bone B">' +
                    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>' +
                    ' Reset B' +
                '</button>' +
                '<button class="bcp-reset-btn bcp-reset-all" id="bcp-reset-all-btn" title="Reset all bones">' +
                    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>' +
                    ' Reset all' +
                '</button>' +
                '<button class="bcp-reset-btn bcp-ik-btn" id="bcp-ik-toggle" title="Enable/disable inverse kinematics (IK)">' +
                    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M12 2v7"/><path d="M12 15v7"/><path d="M2 12h7"/><path d="M15 12h7"/></svg>' +
                    ' IK: OFF' +
                '</button>' +
                '<button class="bcp-reset-btn bcp-bind-btn" id="bcp-bind-mesh" title="Bind selected mesh to the active skeleton (auto-rig)">' +
                    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.2 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.2L12 21l1.9-5.8a2 2 0 0 1 1.2-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.2L12 3Z"/><path d="M5 3v4"/><path d="M3 5h4"/><path d="M19 17v4"/><path d="M17 19h4"/></svg>' +
                    ' Bind' +
                '</button>' +
                '<button class="bcp-random-btn" id="bcp-random-btn" title="Apply a random pose to the selected bone">\uD83C\uDFB2 Random</button>' +
            '</div>';

        document.body.appendChild(panel);
        refreshHandPresetSelect();

        // --- Event Listeners ---
        var sx = document.getElementById("bcp-slider-x");
        var sy = document.getElementById("bcp-slider-y");
        var sz = document.getElementById("bcp-slider-z");

        // Handler with uniform-scale support — synchronize all three axes to the changed axis
        function makeSliderHandler(triggerId) {
            return function () {
                if (uniformScale && currentMode === "scale") {
                    var val = parseFloat(document.getElementById(triggerId).value);
                    sx.value = val; sy.value = val; sz.value = val;
                }
                applySliderValues();
            };
        }

        sx.addEventListener("input", makeSliderHandler("bcp-slider-x"));
        sy.addEventListener("input", makeSliderHandler("bcp-slider-y"));
        sz.addEventListener("input", makeSliderHandler("bcp-slider-z"));
        [sx, sy, sz].forEach(bindPoseHistoryGesture);

        // Block orbit/drag while using sliders
        [sx, sy, sz].forEach(function (sl) {
            sl.addEventListener("mousedown", function () { controls.enabled = false; });
            sl.addEventListener("mouseup",   function () { controls.enabled = true; });
            sl.addEventListener("pointerdown", function (e) { e.stopPropagation(); });
        });

        // Mode buttons
        document.getElementById("bcp-mode-rotate").addEventListener("click", function () { setMode("rotate"); });
        document.getElementById("bcp-mode-translate").addEventListener("click", function () { setMode("translate"); });
        document.getElementById("bcp-mode-scale").addEventListener("click", function () { setMode("scale"); });

        // Reset individual bone
        document.getElementById("bcp-reset-btn").addEventListener("click", function () {
            resetSelectedBone();
        });

        // Reset all bones
        document.getElementById("bcp-reset-all-btn").addEventListener("click", function () {
            resetAllBones();
        });

        // Toggle IK Btn
        var ikToggleBtn = document.getElementById("bcp-ik-toggle");
        if (ikToggleBtn) {
            ikToggleBtn.addEventListener("click", function () {
                var newState = !isIKEnabled;
                setIKEnabled(newState);
                ikToggleBtn.classList.toggle("active", isIKEnabled);
                ikToggleBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M12 2v7"/><path d="M12 15v7"/><path d="M2 12h7"/><path d="M15 12h7"/></svg> ' +
                                        (isIKEnabled ? 'IK: ON' : 'IK: OFF');
            });
        }

        // Static mesh binding
        var btnBind = document.getElementById("bcp-bind-mesh");
        if (btnBind) {
            btnBind.addEventListener("click", function () {
                if (typeof activeItem === "undefined" || !activeItem) {
                    if (typeof showStatus === "function") showStatus("Select an object in the list first", "error");
                    return;
                }
                
                // Try to find a static mesh in the selected object
                var targetMesh = null;
                activeItem.root.traverse(function(child) {
                    if (child.isMesh && !child.isSkinnedMesh && !child.userData.isSkelJoint) {
                        targetMesh = child;
                    }
                });

                if (targetMesh && skeletonBones.length > 0) {
                    bindStaticMeshToSkeleton(targetMesh, skeletonBones);
                } else {
                    if (typeof showStatus === "function") 
                        showStatus(skeletonBones.length === 0 ? "No skeleton detected" : "Object is already bound or invalid", "error");
                }
            });
        }

        // Bone A selector
        document.getElementById("bcp-bone-select").addEventListener("change", function (e) {
            if (e.target.value) selectBoneByName(e.target.value);
        });

        // Bone B selector
        document.getElementById("bcp-bone-select-b").addEventListener("change", function (e) {
            selectBoneBByName(e.target.value);
        });

        // Save pair
        var savePairBtn = document.getElementById("bcp-save-pair-btn");
        if (savePairBtn) {
            savePairBtn.addEventListener("click", function () {
                saveCurrentPair();
            });
        }

        // Link toggle
        var linkBtn = document.getElementById("bcp-link-btn");
        linkBtn.addEventListener("click", function () {
            isBoneLinkEnabled = !isBoneLinkEnabled;
            linkBtn.classList.toggle("active", isBoneLinkEnabled);
            linkBtn.innerHTML = (isBoneLinkEnabled ? "\uD83D\uDD17 Link: ON" : "\uD83D\uDD13 Link: OFF");
            if (typeof showStatus === "function") showStatus("Link " + (isBoneLinkEnabled ? "enabled" : "disabled"));
        });

        // Mirror toggle
        var mirrorBtn = document.getElementById("bcp-mirror-btn");
        mirrorBtn.addEventListener("click", function () {
            isMirrorEnabled = !isMirrorEnabled;
            mirrorBtn.classList.toggle("active", isMirrorEnabled);
            mirrorBtn.innerHTML = (isMirrorEnabled ? "\uD83D\uDD00 Mirror: ON" : "\uD83D\uDD00 Mirror: OFF");
            syncMirrorAxisState();
            if (typeof showStatus === "function") showStatus("Mirror " + (isMirrorEnabled ? "enabled (axis: " + mirrorAxis + ")" : "disabled"));
        });

        // Mirror axis selector
        document.getElementById("bcp-mirror-axis").addEventListener("change", function (e) {
            mirrorAxis = e.target.value;
            if (typeof showStatus === "function") showStatus("Mirror axis: " + mirrorAxis);
        });

        // Reset bone B
        document.getElementById("bcp-reset-b-btn").addEventListener("click", function () {
            resetBoneB();
        });

        // Random pose
        document.getElementById("bcp-random-btn").addEventListener("click", function () {
            randomizeBone();
        });

        // Uniform Scale checkbox
        document.getElementById("bcp-uniform-scale").addEventListener("change", function () {
            uniformScale = this.checked;
            if (uniformScale && currentMode === "scale") {
                var val = parseFloat(document.getElementById("bcp-slider-x").value);
                document.getElementById("bcp-slider-y").value = val;
                document.getElementById("bcp-slider-z").value = val;
                applySliderValues();
            }
        });

        // Prevent click propagation in the panel
        panel.addEventListener("pointerdown", function (e) { e.stopPropagation(); });
        panel.addEventListener("mousedown", function (e) { e.stopPropagation(); });

        document.body.appendChild(panel);
        refreshHandPresetSelect();
        createLayoutControls();
    }

    /**
     * Populate both dropdowns (A and B) with all available bones.
     */
    function populateBoneSelector() {
        var select  = document.getElementById("bcp-bone-select");
        var selectB = document.getElementById("bcp-bone-select-b");
        if (!select) return;

        select.innerHTML  = "";
        if (selectB) selectB.innerHTML = "<option value=''>\u2014 None \u2014</option>";

        skeletonBones.forEach(function (bone) {
            var label = formatBoneName(bone.name) || bone.name;
            var opt = document.createElement("option");
            opt.value = bone.name;
            opt.textContent = label;
            select.appendChild(opt);
            if (selectB) {
                var optB = document.createElement("option");
                optB.value = bone.name;
                optB.textContent = label;
                selectB.appendChild(optB);
            }
        });
    }

    /**
     * Update both dropdowns to reflect the selected bones.
     */
    function updateBoneSelector() {
        var select  = document.getElementById("bcp-bone-select");
        var selectB = document.getElementById("bcp-bone-select-b");
        if (select && selectedBone)   select.value  = selectedBone.name;
        if (selectB && selectedBoneB) selectB.value = selectedBoneB.name;
        else if (selectB && !selectedBoneB) selectB.value = "";
    }

    function showBoneControlPanel() {
        if (currentSkeletonTab !== "bone") return;
        collapseLensForCompactPanels();

        var panel = document.getElementById("bone-control-panel");
        if (panel) {
            panel.classList.add("active");
            var nameEl = document.getElementById("bcp-bone-name");
            if (nameEl && selectedBone) {
                nameEl.textContent = formatBoneName(selectedBone.name) || selectedBone.name;
            }
            populateBoneSelector();
            updateBoneSelector();
        }
        updateModeButtons();
    }

    function hideBoneControlPanel() {
        var panel = document.getElementById("bone-control-panel");
        if (panel) panel.classList.remove("active");
    }

    function updateModeButtons() {
        var btnR = document.getElementById("bcp-mode-rotate");
        var btnT = document.getElementById("bcp-mode-translate");
        var btnS = document.getElementById("bcp-mode-scale");
        if (!btnR) return;

        if (btnR) btnR.classList.toggle("active", currentMode === "rotate");
        if (btnT) btnT.classList.toggle("active", currentMode === "translate");
        if (btnS) btnS.classList.toggle("active", currentMode === "scale");

        // Show/hide the uniform-scale row
        var uniformRow = document.getElementById("bcp-uniform-row");
        if (uniformRow) uniformRow.classList.toggle("visible", currentMode === "scale");
        
        // Synchronize the visual state of the Link and Mirror buttons
        var linkBtn = document.getElementById("bcp-link-btn");
        if (linkBtn) {
            linkBtn.classList.toggle("active", isBoneLinkEnabled);
            linkBtn.innerHTML = (isBoneLinkEnabled ? "\uD83D\uDD17 Link: ON" : "\uD83D\uDD13 Link: OFF");
        }
        
        var mirrorBtn = document.getElementById("bcp-mirror-btn");
        if (mirrorBtn) {
            mirrorBtn.classList.toggle("active", isMirrorEnabled);
            mirrorBtn.innerHTML = (isMirrorEnabled ? "\uD83D\uDD00 Mirror: ON" : "\uD83D\uDD00 Mirror: OFF");
        }
        
        syncMirrorAxisState();

        updateSlidersFromBone();
    }

    // ============================================================
    // SLIDERS — Read and apply
    // ============================================================

    function applySliderValues() {
        if (!selectedBone) return;

        var sx = document.getElementById("bcp-slider-x");
        var sy = document.getElementById("bcp-slider-y");
        var sz = document.getElementById("bcp-slider-z");
        var lx = document.getElementById("bcp-val-x");
        var ly = document.getElementById("bcp-val-y");
        var lz = document.getElementById("bcp-val-z");
        if (!sx) return;

        var vx = parseFloat(sx.value);
        var vy = parseFloat(sy.value);
        var vz = parseFloat(sz.value);

        if (currentMode === "rotate") {
            var d2r = Math.PI / 180;
            selectedBone.rotation.x = vx * d2r;
            selectedBone.rotation.y = vy * d2r;
            selectedBone.rotation.z = vz * d2r;
            if (lx) lx.textContent = vx.toFixed(1) + "\u00B0";
            if (ly) ly.textContent = vy.toFixed(1) + "\u00B0";
            if (lz) lz.textContent = vz.toFixed(1) + "\u00B0";
        } else if (currentMode === "translate") {
            selectedBone.position.x = vx;
            selectedBone.position.y = vy;
            selectedBone.position.z = vz;
            if (lx) lx.textContent = vx.toFixed(3);
            if (ly) ly.textContent = vy.toFixed(3);
            if (lz) lz.textContent = vz.toFixed(3);
        } else if (currentMode === "scale") {
            selectedBone.scale.x = vx;
            selectedBone.scale.y = vy;
            selectedBone.scale.z = vz;
            if (lx) lx.textContent = vx.toFixed(2);
            if (ly) ly.textContent = vy.toFixed(2);
            if (lz) lz.textContent = vz.toFixed(2);
        }

        // Apply to bone B when Link is active
        if (isBoneLinkEnabled && selectedBoneB) {
            applyToSecondaryBone(vx, vy, vz);
        }

        if (isAdvancedHandBone(selectedBone) || (isBoneLinkEnabled && isAdvancedHandBone(selectedBoneB))) invalidateAdvancedHandBaselines();
        propagateBoneChange();
    }

    /**
     * Bring the element forward by incrementing z-index.
     */
    function bringToFront(el) {
        if (!el) return;
        topZIndex++;
        el.style.zIndex = topZIndex;
    }

    function initStackingManagement() {
        // Body event delegation to capture clicks on any floating panel
        document.body.addEventListener("pointerdown", function(e) {
            var panel = e.target.closest(".bone-control-panel, .scene-panel, .dock, .camera-hud, .skeleton-badge");
            if (panel) {
                bringToFront(panel);
            }
        }, { capture: true });
    }

    // ============================================================
    // MODULE — DUAL BONE: Selection, mirror, saved pairs
    // ============================================================

    function loadSavedPairs() {
        var raw = localStorage.getItem("poser3d_saved_pairs");
        if (raw) {
            try {
                savedPairs = JSON.parse(raw);
            } catch(e) {
                savedPairs = {};
            }
        }
        renderSavedPairs();
    }

    function saveCurrentPair() {
        if (!selectedBone || !selectedBoneB) {
            if (typeof showStatus === "function") showStatus("Select both bones (A and B) first", "error");
            return;
        }

        if (!savedPairs[currentModelName]) savedPairs[currentModelName] = [];
        
        // Avoid duplicates
        var exists = savedPairs[currentModelName].some(p => p.a === selectedBone.name && p.b === selectedBoneB.name);
        if (exists) {
            if (typeof showStatus === "function") showStatus("This pair is already saved");
            return;
        }

        savedPairs[currentModelName].push({
            a: selectedBone.name,
            b: selectedBoneB.name
        });

        poser3dStorageSet("poser3d_saved_pairs", JSON.stringify(savedPairs));
        renderSavedPairs();
        if (typeof showStatus === "function") showStatus("Pair saved successfully!");
    }

    function deleteSavedPair(index) {
        if (savedPairs[currentModelName]) {
            savedPairs[currentModelName].splice(index, 1);
            poser3dStorageSet("poser3d_saved_pairs", JSON.stringify(savedPairs));
            renderSavedPairs();
        }
    }

    function renderSavedPairs() {
        var section = document.getElementById("bcp-pairs-section");
        var list = document.getElementById("bcp-pairs-list");
        if (!list || !section) return;

        var modelPairs = savedPairs[currentModelName] || [];
        if (modelPairs.length === 0) {
            section.style.display = "none";
            return;
        }

        section.style.display = "block";
        list.innerHTML = "";

        modelPairs.forEach((pair, idx) => {
            var item = document.createElement("div");
            item.className = "bcp-pair-item";
            
            var label = document.createElement("span");
            label.className = "bcp-pair-label";
            label.textContent = formatBoneName(pair.a) + " \u2194 " + formatBoneName(pair.b);
            label.title = pair.a + " + " + pair.b;
            label.onclick = function() {
                selectBoneByName(pair.a);
                selectBoneBByName(pair.b);
                // Automatically enable Link/Mirror when selecting a saved pair
                isMirrorEnabled = true;
                var mirrorBtn = document.getElementById("bcp-mirror-btn");
                if (mirrorBtn) {
                    mirrorBtn.classList.add("active");
                    mirrorBtn.innerHTML = "\uD83D\uDD00 Mirror: ON";
                    syncMirrorAxisState();
                }
            };

            var delBtn = document.createElement("button");
            delBtn.className = "bcp-pair-del";
            delBtn.innerHTML = "\u2715";
            delBtn.title = "Delete pair";
            delBtn.onclick = function(e) {
                e.stopPropagation();
                deleteSavedPair(idx);
            };

            item.appendChild(label);
            item.appendChild(delBtn);
            list.appendChild(item);
        });
    }

    /**
     * Select bone B (the pair) — color it purple without affecting the gizmo.
     */
    function selectBoneB(bone) {
        // Reset the color of the previous bone B
        if (selectedBoneB) {
            jointHelpers.forEach(function (jh) {
                if (jointToBoneMap.get(jh) === selectedBoneB && selectedBoneB !== selectedBone) {
                    jh.material.color.setHex(COLORS.joint);
                }
            });
        }
        selectedBoneB = bone;
        if (bone) {
            jointHelpers.forEach(function (jh) {
                if (jointToBoneMap.get(jh) === bone && bone !== selectedBone) {
                    jh.material.color.setHex(BONE_B_COLOR);
                }
            });
        }
        updateBoneSelector();
    }

    /**
     * Select bone B by name (used by the B dropdown).
     */
    function selectBoneBByName(boneName) {
        if (!boneName) { selectBoneB(null); return; }
        for (var i = 0; i < skeletonBones.length; i++) {
            if (skeletonBones[i].name === boneName) { selectBoneB(skeletonBones[i]); return; }
        }
        selectBoneB(null);
    }

    /**
     * Auto-detect the symmetric L↔R pair for the selected bone A.
     * Supports patterns: .L/.R  _L/_R  Left/Right  l_/r_
     */
    function autoDetectPair() {
        if (!selectedBone) {
            if (typeof showStatus === "function") showStatus("Select bone A first", "error");
            return;
        }
        var name = selectedBone.name;
        var pairName = null;

        if      (name.endsWith(".L"))         pairName = name.slice(0, -2) + ".R";
        else if (name.endsWith(".R"))         pairName = name.slice(0, -2) + ".L";
        else if (/_[Ll]$/.test(name))         pairName = name.slice(0, -2) + "_R";
        else if (/_[Rr]$/.test(name))         pairName = name.slice(0, -2) + "_L";
        else if (/[Ll]eft/.test(name))        pairName = name.replace(/[Ll]eft/,  function (m) { return m[0] === "L" ? "Right" : "right"; });
        else if (/[Rr]ight/.test(name))       pairName = name.replace(/[Rr]ight/, function (m) { return m[0] === "R" ? "Left"  : "left"; });
        else if (/^[Ll]_/.test(name))         pairName = "R_" + name.slice(2);
        else if (/^[Rr]_/.test(name))         pairName = "L_" + name.slice(2);

        if (pairName) {
            var found = skeletonBones.find(function (b) { return b.name === pairName; });
            if (found) {
                selectBoneB(found);
                if (typeof showStatus === "function") showStatus("Pair detected: " + pairName);
                return;
            }
        }
        if (typeof showStatus === "function") showStatus("Pair not found for: " + (formatBoneName(name) || name), "error");
    }

    /**
     * Apply slider transformations to bone B,
     * with Mirror support (configurable axis negation).
     */
    function applyToSecondaryBone(vx, vy, vz) {
        if (!selectedBoneB || !selectedBone) return;

        var mx = 1, my = 1, mz = 1;
        if (isMirrorEnabled) {
            if (mirrorAxis.indexOf("X") !== -1) mx = -1;
            if (mirrorAxis.indexOf("Y") !== -1) my = -1;
            if (mirrorAxis.indexOf("Z") !== -1) mz = -1;
        }

        if (currentMode === "rotate") {
            var d2r = Math.PI / 180;
            selectedBoneB.rotation.x = vx * d2r * mx;
            selectedBoneB.rotation.y = vy * d2r * my;
            selectedBoneB.rotation.z = vz * d2r * mz;
        } else if (currentMode === "translate") {
            selectedBoneB.position.x = vx * mx;
            selectedBoneB.position.y = vy * my;
            selectedBoneB.position.z = vz * mz;
        } else if (currentMode === "scale") {
            selectedBoneB.scale.x = vx;
            selectedBoneB.scale.y = vy;
            selectedBoneB.scale.z = vz;
        }
        selectedBoneB.updateMatrixWorld(true);
    }

    /**
     * Generate a random pose for bone A (and B when linked).
     * Rotate mode: rotations in [-45°, +45°] per axis.
     * Scale mode: uniform scale in [0.5, 2.0].
     */
    function randomizeBone() {
        if (!selectedBone) {
            if (typeof showStatus === "function") showStatus("Select bone A first", "error");
            return;
        }
        var genRand = function (range) { return (Math.random() * 2 - 1) * range; };

        if (currentMode === "rotate") {
            var rx = genRand(45), ry = genRand(45), rz = genRand(45);
            var d2r = Math.PI / 180;
            selectedBone.rotation.x = rx * d2r;
            selectedBone.rotation.y = ry * d2r;
            selectedBone.rotation.z = rz * d2r;
            if (isBoneLinkEnabled && selectedBoneB) {
                applyToSecondaryBone(rx, ry, rz);
            }
        } else if (currentMode === "translate") {
            var tx = genRand(0.3), ty = genRand(0.3), tz = genRand(0.3);
            selectedBone.position.x = tx;
            selectedBone.position.y = ty;
            selectedBone.position.z = tz;
            if (isBoneLinkEnabled && selectedBoneB) {
                applyToSecondaryBone(tx, ty, tz);
            }
        } else if (currentMode === "scale") {
            var s = 0.5 + Math.random() * 1.5;
            selectedBone.scale.setScalar(s);
            if (isBoneLinkEnabled && selectedBoneB) selectedBoneB.scale.setScalar(s);
        }

        propagateBoneChange();
        updateSlidersFromBone();
        if (typeof showStatus === "function") showStatus("Random pose applied");
    }

    /**
     * Reset bone B to the saved original pose.
     */
    function resetBoneB() {
        const alignMeshToFloor = shouldAlignMeshAfterReset(selectedBoneB);
        if (!selectedBoneB) {
            if (typeof showStatus === "function") showStatus("No bone B selected", "error");
            return;
        }
        var orig = originalTransforms[selectedBoneB.uuid];
        if (orig) {
            selectedBoneB.position.set(orig.px, orig.py, orig.pz);
            selectedBoneB.rotation.set(orig.rx, orig.ry, orig.rz, orig.order || "XYZ");
            selectedBoneB.scale.set(orig.sx, orig.sy, orig.sz);
        } else {
            selectedBoneB.position.set(0, 0, 0);
            selectedBoneB.rotation.set(0, 0, 0);
            selectedBoneB.scale.set(1, 1, 1);
        }
        reapplyActiveProportions(selectedBoneB, alignMeshToFloor);
        selectedBoneB.updateMatrixWorld(true);
        propagateBoneChange();
        if (typeof showStatus === "function") showStatus("Bone B reset");
    }

    function updateSlidersFromBone() {
        if (!selectedBone) return;

        var sx = document.getElementById("bcp-slider-x");
        var sy = document.getElementById("bcp-slider-y");
        var sz = document.getElementById("bcp-slider-z");
        var lx = document.getElementById("bcp-val-x");
        var ly = document.getElementById("bcp-val-y");
        var lz = document.getElementById("bcp-val-z");
        if (!sx) return;

        if (currentMode === "rotate") {
            var r2d = 180 / Math.PI;
            var rx = selectedBone.rotation.x * r2d;
            var ry = selectedBone.rotation.y * r2d;
            var rz = selectedBone.rotation.z * r2d;
            sx.min = -180; sx.max = 180; sx.step = 0.5;
            sy.min = -180; sy.max = 180; sy.step = 0.5;
            sz.min = -180; sz.max = 180; sz.step = 0.5;
            sx.value = rx; sy.value = ry; sz.value = rz;
            if (lx) lx.textContent = rx.toFixed(1) + "\u00B0";
            if (ly) ly.textContent = ry.toFixed(1) + "\u00B0";
            if (lz) lz.textContent = rz.toFixed(1) + "\u00B0";
        } else if (currentMode === "translate") {
            sx.min = -2; sx.max = 2; sx.step = 0.005;
            sy.min = -2; sy.max = 2; sy.step = 0.005;
            sz.min = -2; sz.max = 2; sz.step = 0.005;
            sx.value = selectedBone.position.x;
            sy.value = selectedBone.position.y;
            sz.value = selectedBone.position.z;
            if (lx) lx.textContent = selectedBone.position.x.toFixed(3);
            if (ly) ly.textContent = selectedBone.position.y.toFixed(3);
            if (lz) lz.textContent = selectedBone.position.z.toFixed(3);
        } else if (currentMode === "scale") {
            sx.min = 0.01; sx.max = 3; sx.step = 0.01;
            sy.min = 0.01; sy.max = 3; sy.step = 0.01;
            sz.min = 0.01; sz.max = 3; sz.step = 0.01;
            sx.value = selectedBone.scale.x;
            sy.value = selectedBone.scale.y;
            sz.value = selectedBone.scale.z;
            if (lx) lx.textContent = selectedBone.scale.x.toFixed(2);
            if (ly) ly.textContent = selectedBone.scale.y.toFixed(2);
            if (lz) lz.textContent = selectedBone.scale.z.toFixed(2);
        }
    }

    // ============================================================
    // RESET — Restore original pose
    // ============================================================

    const GROUNDING_CANONICAL_SLOTS = new Set([
        "Hips",
        "LeftUpLeg", "LeftLeg", "LeftFoot", "LeftToeBase",
        "RightUpLeg", "RightLeg", "RightFoot", "RightToeBase"
    ]);

    function resetAffectsGrounding(bones) {
        const rig = activeItem?.humanoidRig;
        if (!rig) return false;
        const groundingChain = new Set();
        ["LeftFoot", "RightFoot", "LeftToeBase", "RightToeBase"].forEach((slot) => {
            let bone = rig.getBone(slot);
            while (bone?.isBone) {
                groundingChain.add(bone.uuid);
                bone = bone.parent;
            }
        });
        const resetBones = Array.isArray(bones) ? bones : [bones];
        return resetBones.filter(Boolean).some((bone) => {
            const slot = rig.boneToSlot?.get(bone);
            return GROUNDING_CANONICAL_SLOTS.has(slot) || groundingChain.has(bone.uuid);
        });
    }

    function shouldAlignMeshAfterReset(bones) {
        return window.Poser3DProportions?.isGrounded?.(activeItem) === true && resetAffectsGrounding(bones);
    }

    function reapplyActiveProportions(resetBone = null, alignMeshToFloor = false) {
        if (typeof activeItem === "undefined" || !activeItem) return;
        if (!window.Poser3DProportions?.isCustomized?.(activeItem)) return;
        const options = { force: true, markDirty: false, preserveManualPositions: resetBone !== null, groundFeet: false, alignMeshToFloor };
        const resetSlot = resetBone ? activeItem.humanoidRig?.boneToSlot?.get(resetBone) : null;
        if (resetSlot) options.excludeManualSlots = [resetSlot];
        window.Poser3DProportions.apply(activeItem, {}, options);
    }

    function resetSelectedBone() {
        const alignMeshToFloor = shouldAlignMeshAfterReset(selectedBone);
        if (!selectedBone) return;
        var orig = originalTransforms[selectedBone.uuid];
        if (orig) {
            selectedBone.position.set(orig.px, orig.py, orig.pz);
            selectedBone.rotation.set(orig.rx, orig.ry, orig.rz, orig.order || "XYZ");
            selectedBone.scale.set(orig.sx, orig.sy, orig.sz);
        } else {
            selectedBone.position.set(0, 0, 0);
            selectedBone.rotation.set(0, 0, 0);
            selectedBone.scale.set(1, 1, 1);
        }
        if (isAdvancedHandBone(selectedBone)) invalidateAdvancedHandBaselines();
        reapplyActiveProportions(selectedBone, alignMeshToFloor);
        propagateBoneChange();
        updateSlidersFromBone();
        if (typeof showStatus === "function") showStatus("Bone reset");
    }

    function resetAllBones() {
        const alignMeshToFloor = shouldAlignMeshAfterReset(skeletonBones);
        skeletonBones.forEach(function (bone) {
            var orig = originalTransforms[bone.uuid];
            if (orig) {
                bone.position.set(orig.px, orig.py, orig.pz);
                bone.rotation.set(orig.rx, orig.ry, orig.rz, orig.order || "XYZ");
                bone.scale.set(orig.sx, orig.sy, orig.sz);
            }
        });
        invalidateAdvancedHandBaselines();
        reapplyActiveProportions(null, alignMeshToFloor);
        propagateBoneChange();
        updateSlidersFromBone();
        if (typeof showStatus === "function") showStatus("All bones reset");
    }

    // ============================================================
    // OVERLAY VISIBILITY
    // ============================================================

    function showOverlay() {
        isSkelVisualEnabled = true;
        if (skeletonGroup) skeletonGroup.visible = true;
        if (transformCtrl) {
            transformCtrl.visible = !!transformCtrl.object;
            transformCtrl.enabled = true;
        }
        syncPoseModeControls();
    }

    function hideOverlay() {
        isSkelVisualEnabled = false;
        if (skeletonGroup) skeletonGroup.visible = false;
        if (transformCtrl) {
            transformCtrl.visible = false;
            transformCtrl.enabled = false;
        }
        syncPoseModeControls();
    }

    function toggleOverlay() {
        toggleSkelVisibility();
    }

    // ============================================================
    // AUTO-HIDE IN EXPORTS
    // ============================================================

    // ============================================================
    // LAYOUT ADJUSTMENT (VERTICAL SPACING)
    // ============================================================

    var currentSpacingMode = 0; // 0: Normal, 1: Spacious
    
    function createLayoutControls() {
        var panel = document.getElementById("bone-control-panel");
        var header = panel ? panel.querySelector(".bcp-header") : null;
        if (!header || document.getElementById("layout-adjuster")) return;

        var btnV = document.createElement("button");
        btnV.id = "layout-adjuster";
        btnV.className = "layout-adjust-btn bcp-layout-btn";
        btnV.innerHTML = '<span class="layout-adjust-icon">\u2195</span>';
        btnV.title = "Adjust bone panel spacing";

        btnV.addEventListener("click", function() {
            currentSpacingMode = (currentSpacingMode + 1) % 2;
            applyLayoutSpacing();
        });

        header.appendChild(btnV);
    }

    function applyLayoutSpacing() {
        var root = document.documentElement;
        if (currentSpacingMode === 1) {
            root.style.setProperty("--bcp-vertical-spacing", "18px");
            if (typeof showStatus === "function") showStatus("Vertical spacing: spacious");
        } else {
            root.style.setProperty("--bcp-vertical-spacing", "12px");
            if (typeof showStatus === "function") showStatus("Vertical spacing: normal");
        }
    }

    var isGlobalMoveEnabled  = false;
    var globalMoveMode       = "translate";
    var isUIVisible          = true;
    var currentSkeletonTab   = "bone";     // "bone" or "pose"
    // ============================================================
    // MODULE 6 — POSE LIBRARY & BONE GROUPS
    // ============================================================

    var savedPoses = {}; // { modelName: { poseName: { boneName: { px, py, pz, rx, ry, rz, sx, sy, sz } } } }
    var savedGroups = {}; // { modelName: { groupName: ["bone1", "bone2"] } }
    var lastBuiltinPoseValidation = null;

    // Built-in full-body presets. Modern presets are procedural: they reset to
    // the bind pose, measure the active skeleton in world space, move IK
    // effectors to anatomically-scaled target positions, and only then apply
    // small manual corrections. This makes them portable across models that
    // share the same rig naming instead of depending on one set of local
    // Euler angles. Positions are approximate metres in the character's rest
    // space: x positive toward the character's left, y upward from the floor,
    // z positive forward.
    var POSE_SOLVER_ORDER = ["foot_l", "foot_r", "hand_l", "hand_r"];
    var BUILTIN_POSES = (window.Poser3DPosePresets && window.Poser3DPosePresets.BUILTIN_POSES) || {};

    var BUILTIN_POSE_CATEGORIES = {
        "T-Pose / Neutral": "Reference",
        "A-Pose / Relaxed": "Reference",
        "Attention": "Reference",
        "Walking": "Locomotion",
        "Running": "Locomotion",
        "Lunge": "Locomotion",
        "Crouching": "Floor and seated",
        "Seated": "Floor and seated",
        "Kneeling": "Floor and seated",
        "Lying Prone": "Floor and lying",
        "Lying on Back": "Floor and lying",
        "Lying on Side": "Floor and lying",
        "Floor Sit / Cross-Legged": "Floor and seated",
        "Swimming": "Floor and lying",
        "Waving": "Gestures and action",
        "Pointing Forward": "Gestures and action",
        "Arms Raised": "Gestures and action",
        "Hands on Hips": "Gestures and action",
        "Guard / Boxing": "Gestures and action",
        "Dance / Contrapposto": "Gestures and action"
    };

    BUILTIN_POSES["Seated (three-quarter)"] = Object.assign({}, BUILTIN_POSES.Seated, {
        description: "Upright seated pose turned 45 degrees for a readable adult silhouette",
        yawDeg: 45
    });
    BUILTIN_POSE_CATEGORIES["Seated (three-quarter)"] = "Floor and seated";

    BUILTIN_POSES["Lying Prone (side view)"] = Object.assign({}, BUILTIN_POSES["Lying Prone"], {
        description: "Face-down lying pose turned sideways for a readable silhouette",
        yawDeg: 90
    });
    BUILTIN_POSE_CATEGORIES["Lying Prone (side view)"] = "Floor and lying";

    BUILTIN_POSES["Lying on Back (side view)"] = Object.assign({}, BUILTIN_POSES["Lying on Back"], {
        description: "Face-up lying pose turned sideways for a readable silhouette",
        yawDeg: 90
    });
    BUILTIN_POSE_CATEGORIES["Lying on Back (side view)"] = "Floor and lying";

    BUILTIN_POSES["Floor Sit / Cross-Legged (three-quarter)"] = Object.assign({}, BUILTIN_POSES["Floor Sit / Cross-Legged"], {
        description: "Cross-legged floor pose turned 45 degrees for a readable silhouette",
        yawDeg: 45
    });
    BUILTIN_POSE_CATEGORIES["Floor Sit / Cross-Legged (three-quarter)"] = "Floor and seated";

    const LEGACY_CANONICAL_BONE_SLOTS = {
        hips: "Hips",
        spine: "Spine",
        chest: "Spine1",
        upperchest: "Spine2",
        neck: "Neck",
        head: "Head",
        shoulder_l: "LeftShoulder",
        upperarm_l: "LeftArm",
        forearm_l: "LeftForeArm",
        hand_l: "LeftHand",
        thigh_l: "LeftUpLeg",
        shin_l: "LeftLeg",
        foot_l: "LeftFoot",
        toe_l: "LeftToeBase",
        shoulder_r: "RightShoulder",
        upperarm_r: "RightArm",
        forearm_r: "RightForeArm",
        hand_r: "RightHand",
        thigh_r: "RightUpLeg",
        shin_r: "RightLeg",
        foot_r: "RightFoot",
        toe_r: "RightToeBase"
    };
    ["left", "right"].forEach((side) => {
        const canonicalSide = side === "left" ? "Left" : "Right";
        ["thumb", "index", "middle", "ring", "pinky"].forEach((finger) => {
            const canonicalFinger = finger[0].toUpperCase() + finger.slice(1);
            for (let joint = 1; joint <= 3; joint += 1) {
                LEGACY_CANONICAL_BONE_SLOTS[`${side}hand${finger}${joint}`] = `${canonicalSide}Hand${canonicalFinger}${joint}`;
            }
        });
    });
    Object.setPrototypeOf(LEGACY_CANONICAL_BONE_SLOTS, null);

    function findSkeletonBone(name) {
        const exact = skeletonBones.find(function (bone) { return bone.name === name; });
        if (exact) return exact;
        const slot = LEGACY_CANONICAL_BONE_SLOTS[String(name || "").toLowerCase()];
        const rig = typeof activeItem !== "undefined" ? activeItem?.humanoidRig : null;
        const canonical = slot && rig?.getBone ? rig.getBone(slot) : null;
        return canonical && skeletonBones.includes(canonical) ? canonical : null;
    }

    function boneWorldPosition(bone) {
        return bone ? bone.getWorldPosition(new THREE.Vector3()) : null;
    }

    function measurePoseSkeleton() {
        skeletonBones.forEach(function (bone) { bone.updateMatrixWorld(true); });
        var hips = boneWorldPosition(findSkeletonBone("hips"));
        var neck = boneWorldPosition(findSkeletonBone("neck"));
        var shoulderL = boneWorldPosition(findSkeletonBone("shoulder_l"));
        var shoulderR = boneWorldPosition(findSkeletonBone("shoulder_r"));
        var footL = boneWorldPosition(findSkeletonBone("foot_l"));
        var footR = boneWorldPosition(findSkeletonBone("foot_r"));
        if (!hips || !neck || !shoulderL || !shoulderR || !footL || !footR) return null;

        // Pose targets are scene/anatomical coordinates: height above the
        // floor, lateral across the body, and horizontal forward/back. The
        // cervical spine naturally leans backward in the bind pose, so using
        // hips→neck directly as "up" contaminates forward targets with a
        // backward z component. Use world up for height and project the
        // shoulder axis onto the ground plane instead.
        var up = new THREE.Vector3(0, 1, 0);
        var left = shoulderL.clone().sub(shoulderR);
        left.addScaledVector(up, -left.dot(up));
        if (left.lengthSq() < 1e-8) left.set(1, 0, 0);
        left.normalize();
        var forward = new THREE.Vector3().crossVectors(left, up);
        if (forward.lengthSq() < 1e-8) forward.set(0, 0, 1);
        forward.normalize();
        var ground = footL.clone().add(footR).multiplyScalar(0.5);
        var hipHeight = Math.max(0.35, hips.clone().sub(ground).dot(up));
        return { ground, up, left, forward, scale: hipHeight / 0.9 };
    }

    function poseTargetPoint(ctx, xyz) {
        return ctx.ground.clone()
            .addScaledVector(ctx.left, xyz[0] * ctx.scale)
            .addScaledVector(ctx.up, xyz[1] * ctx.scale)
            .addScaledVector(ctx.forward, xyz[2] * ctx.scale);
    }

    function poseDirection(ctx, xyz) {
        return new THREE.Vector3()
            .addScaledVector(ctx.left, xyz[0])
            .addScaledVector(ctx.up, xyz[1])
            .addScaledVector(ctx.forward, xyz[2])
            .normalize();
    }

    function applyWorldRotationDelta(bone, worldDelta) {
        if (!bone || !bone.parent) return;
        bone.parent.updateMatrixWorld(true);
        var parentWorld = bone.parent.getWorldQuaternion(new THREE.Quaternion());
        var invParent = parentWorld.clone().invert();
        var localDelta = invParent.clone().multiply(worldDelta).multiply(parentWorld);
        bone.quaternion.multiplyQuaternions(localDelta, bone.quaternion);
        bone.updateMatrixWorld(true);
    }

    function rotateBoneSegment(bone, jointPosition, currentEnd, targetEnd) {
        var current = currentEnd.clone().sub(jointPosition);
        var desired = targetEnd.clone().sub(jointPosition);
        if (current.lengthSq() < 1e-8 || desired.lengthSq() < 1e-8) return;
        current.normalize();
        desired.normalize();
        var angle = current.angleTo(desired);
        if (angle < 1e-5) return;
        var axis = new THREE.Vector3().crossVectors(current, desired);
        if (axis.lengthSq() < 1e-8) return;
        axis.normalize();
        if (bone.parent) {
            var invRot = bone.parent.matrixWorld.clone().extractRotation(bone.parent.matrixWorld).invert();
            axis.transformDirection(invRot);
        }
        var delta = new THREE.Quaternion().setFromAxisAngle(axis.normalize(), angle);
        bone.quaternion.multiplyQuaternions(delta, bone.quaternion);
        bone.updateMatrixWorld(true);
    }

    function perpendicularVector(axis) {
        var seed = Math.abs(axis.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
        return new THREE.Vector3().crossVectors(axis, seed).normalize();
    }

    function solveTwoBoneIK(upperBone, lowerBone, effectorBone, targetPosition, poleDirection) {
        if (window.Poser3DIKHardening?.solveTwoBoneIK) {
            var ownerItem = sceneItemForBone(effectorBone);
            var hardenedResult = window.Poser3DIKHardening.solveTwoBoneIK(
                upperBone,
                lowerBone,
                effectorBone,
                targetPosition,
                poleDirection,
                {
                    humanoidRig: ownerItem?.humanoidRig || null,
                    updateRoot: ownerItem?.root || upperBone
                }
            );
            return hardenedResult.ok;
        }
        if (!upperBone || !lowerBone || !effectorBone) return false;
        upperBone.updateMatrixWorld(true);
        lowerBone.updateMatrixWorld(true);
        effectorBone.updateMatrixWorld(true);

        var rootPos = boneWorldPosition(upperBone);
        var midPos = boneWorldPosition(lowerBone);
        var endPos = boneWorldPosition(effectorBone);
        if (!rootPos || !midPos || !endPos) return false;

        var upperLen = rootPos.distanceTo(midPos);
        var lowerLen = midPos.distanceTo(endPos);
        if (upperLen < 1e-6 || lowerLen < 1e-6) return false;

        var toTarget = targetPosition.clone().sub(rootPos);
        var rawDistance = toTarget.length();
        if (rawDistance < 1e-6) return false;
        var axis = toTarget.clone().normalize();
        var maxReach = upperLen + lowerLen;
        var minReach = Math.abs(upperLen - lowerLen) + 1e-4;
        var distance = Math.max(minReach, Math.min(maxReach - 1e-4, rawDistance));
        var clampedTarget = rootPos.clone().addScaledVector(axis, distance);

        var projected = (upperLen * upperLen - lowerLen * lowerLen + distance * distance) / (2 * distance);
        var bendRadius = Math.sqrt(Math.max(0, upperLen * upperLen - projected * projected));
        var pole = poleDirection && poleDirection.lengthSq() > 1e-8
            ? poleDirection.clone().normalize()
            : perpendicularVector(axis);
        var poleProjected = pole.clone().addScaledVector(axis, -pole.dot(axis));
        if (poleProjected.lengthSq() < 1e-8) poleProjected = perpendicularVector(axis);
        poleProjected.normalize();

        var midTarget = rootPos.clone()
            .addScaledVector(axis, projected)
            .addScaledVector(poleProjected, bendRadius);

        rotateBoneSegment(upperBone, rootPos, midPos, midTarget);
        lowerBone.updateMatrixWorld(true);
        effectorBone.updateMatrixWorld(true);
        midPos = boneWorldPosition(lowerBone);
        endPos = boneWorldPosition(effectorBone);
        rotateBoneSegment(lowerBone, midPos, endPos, clampedTarget);
        effectorBone.updateMatrixWorld(true);
        return true;
    }

    function defaultPosePole(boneName, ctx) {
        var leftSide = /_l$/i.test(boneName);
        var outward = leftSide ? 1 : -1;
        if (/^hand_/i.test(boneName)) {
            return poseDirection(ctx, [outward * 0.65, -0.35, -0.65]);
        }
        return poseDirection(ctx, [outward * 0.12, 0.0, 1.0]);
    }

    function rotateBoneDirection(bone, currentDirection, desiredDirection) {
        var current = currentDirection.clone().normalize();
        var desired = desiredDirection.clone().normalize();
        var angle = current.angleTo(desired);
        if (angle < 1e-5) return;
        var axis = new THREE.Vector3().crossVectors(current, desired);
        if (axis.lengthSq() < 1e-8) axis = perpendicularVector(current);
        axis.normalize();
        applyWorldRotationDelta(bone, new THREE.Quaternion().setFromAxisAngle(axis, angle));
    }

    function orientPoseEffector(effector, referenceLocalDirection, desiredWorldDirection) {
        if (!effector || !referenceLocalDirection || !desiredWorldDirection) return;
        effector.updateMatrixWorld(true);
        var worldRotation = effector.getWorldQuaternion(new THREE.Quaternion());
        var current = referenceLocalDirection.clone().applyQuaternion(worldRotation).normalize();
        rotateBoneDirection(effector, current, desiredWorldDirection);
        effector.updateMatrixWorld(true);
    }

    function captureFootReferenceDirections(ctx) {
        var references = {};
        ["foot_l", "foot_r"].forEach(function (boneName) {
            var foot = findSkeletonBone(boneName);
            if (!foot) return;
            foot.updateMatrixWorld(true);
            var worldRotation = foot.getWorldQuaternion(new THREE.Quaternion());
            // There are no toe bones in the bundled rigs. Treat the rest-pose
            // forward direction as the foot's forward axis and convert it into
            // foot-local space so orientation can be restored after leg IK.
            references[boneName] = ctx.forward.clone()
                .applyQuaternion(worldRotation.clone().invert())
                .normalize();
        });
        return references;
    }

    function orientPoseFeet(preset, ctx, footReferences) {
        ["foot_l", "foot_r"].forEach(function (boneName) {
            var spec = preset.targets && preset.targets[boneName];
            var foot = spec && findSkeletonBone(boneName);
            if (!foot || !footReferences[boneName]) return;
            var desired = poseDirection(ctx, spec.foot || [0, 0, 1]);
            orientPoseEffector(foot, footReferences[boneName], desired);
        });
    }

    function validateBuiltinPoseTargets(name, ctx, preset) {
        var validation = {
            pose: name,
            target_count: 0,
            max_error: 0,
            max_error_units: 0,
            targets: {}
        };
        Object.keys((preset && preset.targets) || {}).forEach(function (boneName) {
            var spec = preset.targets[boneName];
            var effector = findSkeletonBone(boneName);
            if (!effector) {
                validation.targets[boneName] = { ok: false, missing: true };
                return;
            }
            var expected = resolvePoseEffectorTarget(boneName, effector, poseTargetPoint(ctx, spec.p), spec);
            var actual = boneWorldPosition(effector);
            var error = actual ? actual.distanceTo(expected) : Infinity;
            var units = error / ctx.scale;
            validation.target_count++;
            validation.max_error = Math.max(validation.max_error, error);
            validation.max_error_units = Math.max(validation.max_error_units, units);
            validation.targets[boneName] = {
                ok: units < 0.025,
                error: +error.toFixed(5),
                error_units: +units.toFixed(5),
                expected: expected.toArray().map(function (v) { return +v.toFixed(4); }),
                actual: actual ? actual.toArray().map(function (v) { return +v.toFixed(4); }) : null
            };
        });
        validation.ok = validation.target_count === 0 || validation.max_error_units < 0.025;
        return validation;
    }

    function poseEffectorChain(boneName) {
        var side = /_l$/i.test(boneName) ? "l" : "r";
        var upperName = /^hand_/i.test(boneName) ? "upperarm_" + side : "thigh_" + side;
        var lowerName = /^hand_/i.test(boneName) ? "forearm_" + side : "shin_" + side;
        return {
            upper: findSkeletonBone(upperName),
            lower: findSkeletonBone(lowerName)
        };
    }

    function resolvePoseEffectorTarget(boneName, effector, target, spec) {
        var reach = Number(spec && spec.reach);
        if (!Number.isFinite(reach) || reach <= 0) return target;
        var chain = poseEffectorChain(boneName);
        if (!chain.upper || !chain.lower || !effector) return target;
        var rootPos = boneWorldPosition(chain.upper);
        var midPos = boneWorldPosition(chain.lower);
        var endPos = boneWorldPosition(effector);
        var upperLen = rootPos.distanceTo(midPos);
        var lowerLen = midPos.distanceTo(endPos);
        if (upperLen < 1e-6 || lowerLen < 1e-6) return target;
        var direction = target.clone().sub(rootPos);
        var rawDistance = direction.length();
        if (rawDistance < 1e-6) return target;
        var reachDistance = Math.min(rawDistance, (upperLen + lowerLen) * Math.min(1, reach));
        return rootPos.clone().addScaledVector(direction.normalize(), reachDistance);
    }

    function solvePoseEffector(boneName, effector, target, spec, ctx) {
        var chain = poseEffectorChain(boneName);
        var upper = chain.upper;
        var lower = chain.lower;
        var pole = spec.pole ? poseDirection(ctx, spec.pole) : defaultPosePole(boneName, ctx);
        var solvedTarget = resolvePoseEffectorTarget(boneName, effector, target, spec);
        if (solveTwoBoneIK(upper, lower, effector, solvedTarget, pole)) return;
        solveDynamicIK(effector, solvedTarget, spec.chain || 2, spec.iterations || 24);
    }

    function applyManualPoseBones(preset) {
        if (!preset.bones) return;
        Object.keys(preset.bones).forEach(function (boneName) {
            var data = preset.bones[boneName];
            var bone = findSkeletonBone(boneName);
            if (!data || !bone) return;
            if (bone.name === boneName) {
                bone.rotation.set(data.rx, data.ry, data.rz);
                bone.updateMatrixWorld(true);
                return;
            }
            var rig = typeof activeItem !== "undefined" ? activeItem?.humanoidRig : null;
            var slot = LEGACY_CANONICAL_BONE_SLOTS[String(boneName || "").toLowerCase()];
            if (!rig?.adapter || !slot) return;
            var canonical = rig.adapter.getCanonicalWorldQuaternion(slot, bone, new THREE.Quaternion());
            var delta = new THREE.Quaternion().setFromEuler(new THREE.Euler(data.rx || 0, data.ry || 0, data.rz || 0, "XYZ"));
            rig.adapter.setBoneFromCanonicalWorldQuaternion(slot, bone, canonical.multiply(delta));
            bone.updateMatrixWorld(true);
        });
    }

    // ============================================================
    // HAND SHAPES + POSE MIRRORING
    // ============================================================
    var HAND_FINGERS = ["thumb", "index", "middle", "ring", "pinky"];
    // CC0 MakeHuman fight01 finger rotations, converted into a lightweight
    // naturalizing offset. The pure hinge curl closes the hand, while these
    // small per-finger ZYX rotations reproduce the stagger, twist, and
    // transverse arch of an authored hand pose instead of bending all four
    // fingers as parallel mechanical claws.
    var HAND_NATURAL_ZYX = {
        index: [[62.6, -15.1, 44.4], [55.4, -15.2, 39.0], [66.9, -10.7, 49.1]],
        middle: [[47.3, -33.3, 36.9], [66.0, -30.3, 55.6], [71.7, -30.8, 60.0]],
        ring: [[43.5, -43.5, 32.8], [67.9, -42.8, 57.6], [65.9, -46.0, 53.5]],
        pinky: [[19.7, -42.5, 17.6], [83.0, -59.5, 81.6], [28.6, -48.8, 26.8]]
    };
    var HAND_PRESETS = (window.Poser3DPosePresets && window.Poser3DPosePresets.HAND_PRESETS) || {};

    function canonicalHandPresetName(name) {
        var wanted = String(name || "").trim().toLowerCase();
        return Object.keys(HAND_PRESETS).find(function (presetName) {
            return presetName.toLowerCase() === wanted;
        }) || null;
    }

    function handBone(side, finger, jointIndex) {
        var prefix = side === "left" ? "lefthand" : "righthand";
        return findSkeletonBone(prefix + finger + jointIndex);
    }

    function restoreBoneRestRotation(bone) {
        var original = originalTransforms[bone.uuid];
        if (original) bone.rotation.set(original.rx, original.ry, original.rz, original.order || "XYZ");
        else bone.rotation.set(0, 0, 0);
    }

    function handWidthVector(handSide) {
        var indexBase = handBone(handSide, "index", 1);
        var pinkyBase = handBone(handSide, "pinky", 1);
        if (!indexBase || !pinkyBase) return null;
        var width = boneWorldPosition(pinkyBase).sub(boneWorldPosition(indexBase));
        return width.lengthSq() > 1e-10 ? width.normalize() : null;
    }

    function handPalmNormal(handSide) {
        var wristBone = findSkeletonBone(handSide === "left" ? "hand_l" : "hand_r");
        var indexBase = handBone(handSide, "index", 1);
        var pinkyBase = handBone(handSide, "pinky", 1);
        if (!wristBone || !indexBase || !pinkyBase) return null;
        var indexVector = boneWorldPosition(indexBase).sub(boneWorldPosition(wristBone));
        var pinkyVector = boneWorldPosition(pinkyBase).sub(boneWorldPosition(wristBone));
        var normal = indexVector.cross(pinkyVector).negate();
        return normal.lengthSq() > 1e-10 ? normal.normalize() : null;
    }

    function fingerSegmentDirection(handSide, finger, jointIndex) {
        var bone = handBone(handSide, finger, jointIndex);
        if (!bone) return null;
        var reference = jointIndex < 3 ? handBone(handSide, finger, jointIndex + 1) : handBone(handSide, finger, jointIndex - 1);
        if (!reference) return null;
        var direction = jointIndex < 3
            ? boneWorldPosition(reference).sub(boneWorldPosition(bone))
            : boneWorldPosition(bone).sub(boneWorldPosition(reference));
        return direction.lengthSq() > 1e-10 ? direction.normalize() : null;
    }

    function fingerCurlAxis(handSide, finger, jointIndex, widthVector) {
        var direction = fingerSegmentDirection(handSide, finger, jointIndex);
        if (!direction || !widthVector) return null;
        // The anatomical flexion axis is the across-knuckles width vector,
        // orthogonalized against the current segment direction. Positive
        // rotation about that axis wraps the finger inward across the palm;
        // a single world-space X rotation was visibly hyperextending it.
        var axis = widthVector.clone().addScaledVector(direction, -widthVector.dot(direction));
        return axis.lengthSq() > 1e-8 ? axis.normalize() : null;
    }

    function applyFingerAxisRotation(bone, axis, angleRadians) {
        if (!axis || !Number.isFinite(angleRadians) || Math.abs(angleRadians) < 1e-8) return false;
        // `axis` is measured in world space, while `bone.quaternion` is local
        // to its parent bone. Convert the axis into the parent's frame before
        // premultiplying; using the world axis directly leaves the first joint
        // looking plausible but twists every distal joint out of its hinge plane.
        var parentQuaternion = bone.parent
            ? bone.parent.getWorldQuaternion(new THREE.Quaternion())
            : new THREE.Quaternion();
        var parentInverse = parentQuaternion.clone().invert();
        var localAxis = axis.clone().applyQuaternion(parentInverse);
        if (localAxis.lengthSq() < 1e-10) return false;
        var rotation = new THREE.Quaternion().setFromAxisAngle(localAxis.normalize(), angleRadians);
        bone.quaternion.premultiply(rotation);
        return true;
    }

    function applyEulerDelta(bone, x, y, z, order) {
        var delta = new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, order));
        bone.quaternion.multiply(delta);
    }

    function applyNaturalFingerRotation(bone, components, mirrorSign, scale) {
        if (!scale) return;
        applyEulerDelta(
            bone,
            (components[0] || 0) * scale * Math.PI / 180,
            (components[1] || 0) * mirrorSign * scale * Math.PI / 180,
            (components[2] || 0) * mirrorSign * scale * Math.PI / 180,
            "ZYX"
        );
    }

    function applyHandPreset(name, side) {
        if (lockedObjectBlocked()) return false;
        var rawName = String(name || "").trim();
        var isExplicitCustom = rawName.indexOf("custom:") === 0;
        var lookupName = isExplicitCustom ? rawName.slice(7).trim() : rawName;
        var presetName = isExplicitCustom ? null : canonicalHandPresetName(lookupName);
        var preset = presetName && HAND_PRESETS[presetName];
        if (!preset) {
            var customMap = window.Poser3DPosePresets?.listCustomHands?.() || {};
            var customPreset = lookupName && Object.prototype.hasOwnProperty.call(customMap, lookupName) ? customMap[lookupName] : null;
            if (customPreset && typeof customPreset === "object") {
                if (customPreset.fingers || customPreset.palmSpread !== undefined) {
                    return Boolean(applyAdvancedHandState(side, customPreset));
                }
                if (customPreset.defaultCurl || customPreset.thumbCurl) {
                    var rawDef = Array.isArray(customPreset.defaultCurl) ? customPreset.defaultCurl : [];
                    var safeDefaultCurl = [0, 1, 2].map(function (idx) {
                        var v = Number(rawDef[idx]);
                        return Number.isFinite(v) ? v : 0;
                    });
                    var rawThumb = Array.isArray(customPreset.thumbCurl) ? customPreset.thumbCurl : [];
                    var safeThumbCurl = [0, 1, 2].map(function (idx) {
                        return rawThumb[idx] !== undefined ? rawThumb[idx] : [0, 0, 0];
                    });
                    preset = Object.assign({}, customPreset, {
                        defaultCurl: safeDefaultCurl,
                        thumbCurl: safeThumbCurl
                    });
                }
            }
        }
        if (!preset || skeletonBones.length === 0) return false;
        var sides = side === "left" || side === "right" ? [side] : ["left", "right"];
        var applied = 0;
        var d2r = Math.PI / 180;

        sides.forEach(function (handSide) {
            // Axes are measured from the finger rest layout, not whatever
            // pose the user happened to start from.
            HAND_FINGERS.forEach(function (finger) {
                for (var resetIndex = 1; resetIndex <= 3; resetIndex++) {
                    var resetBone = handBone(handSide, finger, resetIndex);
                    if (resetBone) restoreBoneRestRotation(resetBone);
                }
            });
            if (currentModel) currentModel.updateMatrixWorld(true);
            var mirrorSign = handSide === "right" ? -1 : 1;

            Object.keys(HAND_NATURAL_ZYX).forEach(function (finger) {
                var naturalScale = preset.naturalizeOverrides && Object.prototype.hasOwnProperty.call(preset.naturalizeOverrides, finger)
                    ? preset.naturalizeOverrides[finger]
                    : preset.naturalize || 0;
                if (!naturalScale) return;
                HAND_NATURAL_ZYX[finger].forEach(function (components, naturalIndex) {
                    var naturalBone = handBone(handSide, finger, naturalIndex + 1);
                    if (!naturalBone) return;
                    applyNaturalFingerRotation(naturalBone, components, mirrorSign, naturalScale);
                    naturalBone.updateMatrixWorld(true);
                });
            });
            if (currentModel) currentModel.updateMatrixWorld(true);
            if (preset.spread) {
                var palmNormal = handPalmNormal(handSide);
                Object.keys(preset.spread).forEach(function (finger) {
                    var spreadBone = handBone(handSide, finger, 1);
                    var spreadAngle = (preset.spread[finger] || 0) * d2r;
                    if (spreadBone && palmNormal && Math.abs(spreadAngle) > 1e-8) {
                        applyFingerAxisRotation(spreadBone, palmNormal, spreadAngle);
                        spreadBone.updateMatrixWorld(true);
                    }
                });
            }
            var widthVector = handWidthVector(handSide);

            HAND_FINGERS.forEach(function (finger) {
                var curl = finger === "thumb" ? preset.thumbCurl : (preset.overrides && preset.overrides[finger]) || preset.defaultCurl;
                for (var jointIndex = 1; jointIndex <= 3; jointIndex++) {
                    var bone = handBone(handSide, finger, jointIndex);
                    if (!bone) continue;
                    if (finger === "thumb") {
                        var components = Array.isArray(curl[jointIndex - 1]) ? curl[jointIndex - 1] : [curl[jointIndex - 1] || 0, 0, 0];
                        applyEulerDelta(
                            bone,
                            (components[0] || 0) * d2r,
                            (components[1] || 0) * mirrorSign * d2r,
                            (components[2] || 0) * mirrorSign * d2r,
                            "XYZ"
                        );
                    } else {
                        var angle = (curl[jointIndex - 1] || 0) * d2r;
                        var axis = fingerCurlAxis(handSide, finger, jointIndex, widthVector);
                        if (!applyFingerAxisRotation(bone, axis, angle * mirrorSign)) bone.rotation.x -= angle * mirrorSign;
                    }
                    bone.updateMatrixWorld(true);
                    applied++;
                }
            });
        });

        if (!applied) {
            if (typeof showStatus === "function") showStatus("No compatible finger bones found", "error");
            return false;
        }
        if (currentModel) currentModel.updateMatrixWorld(true);
        invalidateAdvancedHandBaselines();
        propagateBoneChange();
        if (typeof showStatus === "function") showStatus("Hand preset '" + presetName + "' applied");
        return true;
    }

    var advancedHandStatesByRoot = typeof WeakMap !== "undefined" ? new WeakMap() : null;
    var fallbackAdvancedHandStates = null;

    function freshAdvancedHandStates() {
        var controller = window.Poser3DHandRigController;
        return {
            left: controller ? controller.createDefaultHandState() : { curl: {}, spread: {}, palmSpread: 0 },
            right: controller ? controller.createDefaultHandState() : { curl: {}, spread: {}, palmSpread: 0 }
        };
    }

    function advancedHandStates() {
        var key = (typeof activeItem !== "undefined" && activeItem && (activeItem.root || activeItem.object)) || currentModel;
        if (!key || !advancedHandStatesByRoot) {
            if (!fallbackAdvancedHandStates) fallbackAdvancedHandStates = freshAdvancedHandStates();
            return fallbackAdvancedHandStates;
        }
        var states = advancedHandStatesByRoot.get(key);
        if (!states) {
            states = freshAdvancedHandStates();
            advancedHandStatesByRoot.set(key, states);
        }
        return states;
    }

    var advancedHandBaselinesByRoot = typeof WeakMap !== "undefined" ? new WeakMap() : null;
    var fallbackAdvancedHandBaselines = null;

    function advancedHandRootKey() {
        return (typeof activeItem !== "undefined" && activeItem && (activeItem.root || activeItem.object)) || currentModel || null;
    }

    function advancedHandBaselineStore(create) {
        var key = advancedHandRootKey();
        if (!key || !advancedHandBaselinesByRoot) {
            if (!fallbackAdvancedHandBaselines && create) fallbackAdvancedHandBaselines = { left: null, right: null };
            return fallbackAdvancedHandBaselines;
        }
        var store = advancedHandBaselinesByRoot.get(key);
        if (!store && create) {
            store = { left: null, right: null };
            advancedHandBaselinesByRoot.set(key, store);
        }
        return store || null;
    }

    function resetAdvancedHandStateValues() {
        var states = advancedHandStates();
        var fresh = freshAdvancedHandStates();
        ["left", "right"].forEach(function (handSide) {
            states[handSide].palmSpread = 0;
            Object.keys(fresh[handSide].curl).forEach(function (finger) {
                states[handSide].curl[finger] = fresh[handSide].curl[finger];
                states[handSide].spread[finger] = fresh[handSide].spread[finger];
            });
        });
        ["hand-state-curl", "hand-state-spread", "hand-state-palm"].forEach(function (id) {
            var input = document.getElementById(id);
            if (input) input.value = "0";
        });
    }

    function invalidateAdvancedHandBaselines() {
        var key = advancedHandRootKey();
        if (key && advancedHandBaselinesByRoot) advancedHandBaselinesByRoot.delete(key);
        fallbackAdvancedHandBaselines = null;
        resetAdvancedHandStateValues();
    }

    function isAdvancedHandBone(bone) {
        var rig = typeof activeItem !== "undefined" && activeItem ? activeItem.humanoidRig : null;
        var slot = bone && rig && rig.boneToSlot ? rig.boneToSlot.get(bone) : null;
        if (slot) return /^(Left|Right)Hand(Thumb|Index|Middle|Ring|Pinky)[123]$/.test(slot);
        return /^(left|right)hand(thumb|index|middle|ring|pinky)[123]$/i.test(bone && bone.name || "");
    }

    function captureAdvancedHandBaseline(rig, side) {
        var controller = window.Poser3DHandRigController;
        var prefix = side === "left" ? "LeftHand" : "RightHand";
        var fingerPattern = new RegExp("^" + prefix + "(Thumb|Index|Middle|Ring|Pinky)[123]$");
        var baselines = new Map();
        Object.keys(rig.slots || {}).forEach(function (slot) {
            if (!fingerPattern.test(slot)) return;
            var bone = rig.getBone(slot);
            if (bone) baselines.set(bone.uuid, bone.quaternion.clone());
        });
        if (controller && controller.resolvePalmRayBones) {
            var palmRays = controller.resolvePalmRayBones(rig, side).bones;
            Object.keys(palmRays).forEach(function (ray) {
                var bone = palmRays[ray];
                if (bone) baselines.set(bone.uuid, bone.quaternion.clone());
            });
        }
        return { quats: baselines, startPalmSpread: 0 };
    }

    function advancedFingerStateActive(state) {
        var controller = window.Poser3DHandRigController;
        var fingers = controller ? controller.FINGER_NAMES : HAND_FINGERS;
        return fingers.some(function (finger) {
            return Math.abs((state.curl && state.curl[finger]) || 0) > 1e-8
                || Math.abs((state.spread && state.spread[finger]) || 0) > 1e-8;
        });
    }

    function mergeAdvancedHandState(state, update) {
        if (!state || !update) return state;
        var controller = window.Poser3DHandRigController;
        var fingers = controller ? controller.FINGER_NAMES : HAND_FINGERS;
        if (update.curl && typeof update.curl === "object") {
            fingers.forEach(function (finger) {
                if (Number.isFinite(Number(update.curl[finger]))) {
                    state.curl[finger] = THREE.MathUtils.clamp(Number(update.curl[finger]), 0, 1);
                }
            });
        }
        if (update.spread && typeof update.spread === "object") {
            fingers.forEach(function (finger) {
                if (Number.isFinite(Number(update.spread[finger]))) {
                    state.spread[finger] = THREE.MathUtils.clamp(Number(update.spread[finger]), -1, 1);
                }
            });
        }
        if (Number.isFinite(Number(update.palmSpread))) {
            state.palmSpread = THREE.MathUtils.clamp(Number(update.palmSpread), -1, 1);
        }
        return state;
    }

    function applyAdvancedHandState(side, update) {
        if (lockedObjectBlocked()) return { ok: false, applied: 0, reason: "object-locked" };
        var controller = window.Poser3DHandRigController;
        var rig = typeof activeItem !== "undefined" && activeItem ? activeItem.humanoidRig : null;
        if (!controller || !rig || !rig.hasFingers) {
            if (typeof showStatus === "function") showStatus("No compatible canonical finger rig found", "error");
            return { ok: false, applied: 0, reason: "no-finger-rig" };
        }
        var states = advancedHandStates();
        var baselineStore = advancedHandBaselineStore(true);
        var sides = side === "left" || side === "right" ? [side] : ["left", "right"];
        var applied = 0;
        sides.forEach(function (handSide) {
            var inactivePalmState = Math.abs(states[handSide].palmSpread || 0) < 1e-8
                && !advancedFingerStateActive(states[handSide]);
            if (!baselineStore[handSide] || inactivePalmState) {
                baselineStore[handSide] = captureAdvancedHandBaseline(rig, handSide);
                baselineStore[handSide].startPalmSpread = states[handSide].palmSpread || 0;
            }
            mergeAdvancedHandState(states[handSide], update || {});
            var result;
            if (!advancedFingerStateActive(states[handSide]) && controller.applyIncrementalPalmSpreadDelta) {
                result = controller.applyIncrementalPalmSpreadDelta(
                    rig,
                    handSide,
                    baselineStore[handSide].quats,
                    (states[handSide].palmSpread || 0) - (baselineStore[handSide].startPalmSpread || 0)
                );
            } else {
                result = controller.applyHandPoseWithPalmSpread(rig, handSide, states[handSide]);
            }
            if (result && result.ok) applied += result.applied;
        });
        if (!applied) {
            if (typeof showStatus === "function") showStatus("No compatible finger bones found", "error");
            return { ok: false, applied: 0, reason: "no-matching-finger-bones" };
        }
        if (currentModel) currentModel.updateMatrixWorld(true);
        propagateBoneChange();
        if (typeof showStatus === "function") showStatus("Advanced hand state applied");
        return { ok: true, applied: applied };
    }

    function getAdvancedHandState(side) {
        var states = advancedHandStates();
        var controller = window.Poser3DHandRigController;
        var state = states[side === "right" ? "right" : "left"];
        return controller ? controller.cloneHandState(state) : JSON.parse(JSON.stringify(state));
    }

    function mirrorBoneName(name) {
        if (name.endsWith("_l")) return name.slice(0, -2) + "_r";
        if (name.endsWith("_L")) return name.slice(0, -2) + "_R";
        if (name.endsWith("_r")) return name.slice(0, -2) + "_l";
        if (name.endsWith("_R")) return name.slice(0, -2) + "_L";
        if (/^lefthand/i.test(name)) return name.replace(/^lefthand/i, "righthand");
        if (/^righthand/i.test(name)) return name.replace(/^righthand/i, "lefthand");
        if (/left/i.test(name)) return name.replace(/left/i, function (match) { return match[0] === "L" ? "Right" : "right"; });
        if (/right/i.test(name)) return name.replace(/right/i, function (match) { return match[0] === "R" ? "Left" : "left"; });
        if (/^[Ll]_/.test(name)) return "R_" + name.slice(2);
        if (/^[Rr]_/.test(name)) return "L_" + name.slice(2);
        if (name.endsWith(".L")) return name.slice(0, -2) + ".R";
        if (name.endsWith(".R")) return name.slice(0, -2) + ".L";
        return null;
    }

    function mirrorPose() {
        if (lockedObjectBlocked()) return false;
        if (!skeletonBones.length) return false;
        var byName = new Map(skeletonBones.map(function (bone) { return [bone.name, bone]; }));
        var hasPairs = skeletonBones.some(function (bone) {
            var pairName = mirrorBoneName(bone.name || "");
            return Boolean(pairName && byName.get(pairName));
        });
        if (!hasPairs) {
            if (typeof showStatus === "function") showStatus("No mirrored left/right bone pairs found", "error");
            return false;
        }
        var rotations = new Map(skeletonBones.map(function (bone) { return [bone, bone.rotation.clone()]; }));
        var positions = new Map(skeletonBones.map(function (bone) { return [bone, bone.position.clone()]; }));

        skeletonBones.forEach(function (bone) {
            var pairName = mirrorBoneName(bone.name || "");
            var pair = pairName && byName.get(pairName);
            var source = rotations.get(pair || bone);
            if (!source) return;
            // Mirroring across the character's YZ plane maps local XYZ Euler
            // rotations to (x, -y, -z), matching the established pair-mirror
            // convention used elsewhere in the editor.
            bone.rotation.set(source.x, -source.y, -source.z);
        });

        var hips = findSkeletonBone("hips");
        if (hips && positions.has(hips)) hips.position.x = -positions.get(hips).x;

        skeletonBones.forEach(function (bone) { bone.updateMatrixWorld(true); });
        if (currentModel) currentModel.updateMatrixWorld(true);
        invalidateAdvancedHandBaselines();
        propagateBoneChange();
        syncIKTargets();
        updateSlidersFromBone();
        if (typeof showStatus === "function") showStatus("Pose mirrored");
        return true;
    }

    function applyBuiltinPose(name, options) {
        if (lockedObjectBlocked()) return false;
        var preset = BUILTIN_POSES[name];
        if (!preset || skeletonBones.length === 0) return;
        options = options || {};
        var allowedBones = (options.regions && window.Poser3DPosePresets?.bonesForRegions)
            ? window.Poser3DPosePresets.bonesForRegions(options.regions)
            : null;
        var blendStrength = Number.isFinite(Number(options.strength))
            ? Math.max(0, Math.min(1, Number(options.strength)))
            : 1;
        var preSnapshot = (allowedBones || blendStrength < 0.999)
            ? skeletonBones.map(function (bone) {
                return {
                    bone: bone,
                    pos: bone.position.clone(),
                    quat: bone.quaternion.clone(),
                    scl: bone.scale.clone()
                };
            })
            : null;

        // Presets are complete poses, not deltas layered over whatever pose is
        // currently loaded. Reset first so repeated application is deterministic.
        resetAllBones();
        var ctx = measurePoseSkeleton();
        if (!ctx) {
            if (preSnapshot) {
                preSnapshot.forEach(function (entry) {
                    entry.bone.position.copy(entry.pos);
                    entry.bone.quaternion.copy(entry.quat);
                    entry.bone.scale.copy(entry.scl);
                });
                forceSkeletonUpdate();
            }
            if (typeof showStatus === "function") showStatus("Pose preset requires the standard body rig", "error");
            return;
        }

        var hips = findSkeletonBone("hips");
        var orig = hips && originalTransforms[hips.uuid];
        if (orig && preset.hipsY) {
            hips.position.y = orig.py * preset.hipsY;
            hips.updateMatrixWorld(true);
        }
        if (orig && preset.hipsOffset) {
            hips.position.x = orig.px + preset.hipsOffset[0] * ctx.scale;
            hips.position.z = orig.pz + preset.hipsOffset[2] * ctx.scale;
            if (!preset.hipsY) hips.position.y = orig.py + preset.hipsOffset[1] * ctx.scale;
            hips.updateMatrixWorld(true);
        }

        var footReferences = captureFootReferenceDirections(ctx);
        applyManualPoseBones(preset);

        POSE_SOLVER_ORDER.forEach(function (boneName) {
            var spec = preset.targets && preset.targets[boneName];
            var effector = spec && findSkeletonBone(boneName);
            if (!effector) return;
            var target = poseTargetPoint(ctx, spec.p);
            solvePoseEffector(boneName, effector, target, spec, ctx);
        });

        orientPoseFeet(preset, ctx, footReferences);
        if (preSnapshot) {
            preSnapshot.forEach(function (entry) {
                var b = entry.bone;
                if (allowedBones && !allowedBones.has(b.name)) {
                    b.position.copy(entry.pos);
                    b.quaternion.copy(entry.quat);
                    b.scale.copy(entry.scl);
                } else if (blendStrength < 0.999) {
                    var solvedPos = b.position.clone();
                    var solvedQuat = b.quaternion.clone();
                    var solvedScl = b.scale.clone();
                    b.position.copy(entry.pos).lerp(solvedPos, blendStrength);
                    b.scale.copy(entry.scl).lerp(solvedScl, blendStrength);
                    b.quaternion.copy(entry.quat).slerp(solvedQuat, blendStrength).normalize();
                }
            });
        }
        propagateBoneChange();
        syncIKTargets();
        updateSlidersFromBone();
        lastBuiltinPoseValidation = validateBuiltinPoseTargets(name, ctx, preset);
        if (typeof activeItem !== "undefined" && activeItem) {
            activeItem.poseLabel = name;
            if (Number.isFinite(preset.yawDeg) && window.Poser3DFacing?.setFacing) {
                window.Poser3DFacing.setFacing(activeItem, preset.yawDeg, { announce: false });
            }
        }
        if (typeof showStatus === "function") showStatus("Pose '" + name + "' applied!");
        return lastBuiltinPoseValidation;
    }

    function persistData() {
        try {
            localStorage.setItem("Poser3D_SavedPoses_v1", JSON.stringify(savedPoses));
            localStorage.setItem("Poser3D_SavedGroups_v1", JSON.stringify(savedGroups));
        } catch (e) {
            console.error("[SkeletonRig] Failed to save to localStorage:", e);
        }
    }

    function loadPersistedData() {
        try {
            var p = localStorage.getItem("Poser3D_SavedPoses_v1");
            var g = localStorage.getItem("Poser3D_SavedGroups_v1");
            if (p) savedPoses = JSON.parse(p);
            if (g) savedGroups = JSON.parse(g);
            console.log("[SkeletonRig] Data loaded successfully.");
        } catch (e) {
            console.warn("[SkeletonRig] Error loading saved data:", e);
        }
    }

    function saveCurrentPose(poseName) {
        if (!currentModelName || skeletonBones.length === 0) return;
        if (!savedPoses[currentModelName]) savedPoses[currentModelName] = {};

        var poseData = {};
        // Poses save the entire skeleton state for easier reuse.
        skeletonBones.forEach(function (bone) {
            poseData[bone.name] = {
                px: bone.position.x, py: bone.position.y, pz: bone.position.z,
                rx: bone.rotation.x, ry: bone.rotation.y, rz: bone.rotation.z,
                order: bone.rotation.order || "XYZ",
                sx: bone.scale.x,    sy: bone.scale.y,    sz: bone.scale.z
            };
        });

        savedPoses[currentModelName][poseName] = poseData;
        persistData();
        if (typeof showStatus === "function") showStatus("Pose '" + poseName + "' saved!");
        updatePoseLibraryUI();
    }

    function applyPose(poseName) {
        if (lockedObjectBlocked()) return false;
        if (!currentModelName || !savedPoses[currentModelName]) return;
        var poseData = savedPoses[currentModelName][poseName];
        if (!poseData) return;

        skeletonBones.forEach(function (bone) {
            var data = poseData[bone.name];
            if (data) {
                bone.position.set(data.px, data.py, data.pz);
                bone.rotation.set(data.rx, data.ry, data.rz, data.order || "XYZ");
                bone.scale.set(data.sx, data.sy, data.sz);
                bone.updateMatrixWorld(true);
            }
        });

        invalidateAdvancedHandBaselines();
        propagateBoneChange();
        syncIKTargets();
        updateSlidersFromBone();
        if (typeof showStatus === "function") showStatus("Pose '" + poseName + "' applied!");
    }

    function saveBoneGroup(groupName) {
        if (!currentModelName || selectedBonesGroup.length === 0) {
            if (typeof showStatus === "function") showStatus("Select bones using Shift+Click first!", "error");
            return;
        }
        if (!savedGroups[currentModelName]) savedGroups[currentModelName] = {};

        var names = selectedBonesGroup.map(function(b) { return b.name; });
        savedGroups[currentModelName][groupName] = names;
        persistData();
        if (typeof showStatus === "function") showStatus("Group '" + groupName + "' saved!");
        updatePoseLibraryUI();
    }

    function selectBoneGroup(groupName) {
        if (!currentModelName || !savedGroups[currentModelName]) return;
        var names = savedGroups[currentModelName][groupName];
        if (!names) return;

        deselectBone();

        skeletonBones.forEach(function(bone) {
            if (names.includes(bone.name)) {
                selectedBonesGroup.push(bone);
                jointHelpers.forEach(function(jh) {
                    if (jointToBoneMap.get(jh) === bone) jh.material.color.setHex(COLORS.jointSelected);
                });
            }
        });

        if (selectedBonesGroup.length > 0) {
            selectedBone = selectedBonesGroup[selectedBonesGroup.length - 1]; // Primary bone for the gizmo
            if (transformCtrl) transformCtrl.attach(selectedBone);
            showBoneLabel("Group: " + groupName);
            showBoneControlPanel();
            updateBoneSelector();
        }
    }

    function createPoseLibraryPanel() {
        if (document.getElementById("pose-library-panel")) return;

        var panel = document.createElement("div");
        panel.id = "pose-library-panel";
        panel.className = "pose-library-panel";
        panel.innerHTML =
            '<div class="plp-header">Pose library</div>' +
            '<details class="plp-accordion" open>' +
                '<summary class="plp-accordion-summary">Quick Poses</summary>' +
                '<div class="plp-section" style="border-bottom:none;">' +
                    '<div class="plp-input-row">' +
                        '<input type="text" id="plp-pose-input" placeholder="e.g. Closed fist" autocomplete="off" />' +
                        '<button id="plp-save-pose-btn" title="Save current pose">Save</button>' +
                    '</div>' +
                    '<div class="plp-input-row plp-filter-row">' +
                        '<input type="text" id="plp-pose-filter" placeholder="Filter poses…" autocomplete="off" />' +
                        '<button id="btn-mirror-pose" title="Mirror the current pose left/right">Mirror</button>' +
                    '</div>' +
                    '<ul id="plp-pose-list" class="plp-list plp-pose-list"></ul>' +
                '</div>' +
            '</details>' +
            '<details class="plp-accordion">' +
                '<summary class="plp-accordion-summary">Hand Shapes &amp; Fingers</summary>' +
                '<div class="plp-section" style="border-bottom:none;">' +
                    '<div class="plp-input-row">' +
                        '<select id="hand-preset-select" title="Hand shape preset">' +
                            '<option>Open</option><option selected>Relaxed</option><option>Fist</option><option>Point</option><option>Thumbs Up</option>' +
                        '</select>' +
                        '<select id="hand-preset-side" title="Which hand to pose">' +
                            '<option value="both">Both</option><option value="left">Left</option><option value="right">Right</option>' +
                        '</select>' +
                        '<button id="btn-apply-hand-preset" title="Apply the selected hand shape">Apply</button>' +
                    '</div>' +
                    '<div class="plp-title" style="margin-top:4px;">Procedural hand state</div>' +
                    '<div class="plp-input-row" title="Choose a finger, then adjust its curl">' +
                        '<select id="hand-state-finger" title="Finger to adjust">' +
                            '<option value="all">All fingers</option><option value="thumb">Thumb</option><option value="index">Index</option><option value="middle">Middle</option><option value="ring">Ring</option><option value="pinky">Pinky</option>' +
                        '</select>' +
                        '<span style="align-self:center;font-size:10px;color:var(--text-muted);">Curl</span>' +
                        '<input type="range" id="hand-state-curl" min="0" max="100" value="0" title="Finger curl" />' +
                    '</div>' +
                    '<div class="plp-input-row" title="Per-finger lateral spread">' +
                        '<span style="align-self:center;font-size:10px;color:var(--text-muted);min-width:38px;">Spread</span>' +
                        '<input type="range" id="hand-state-spread" min="-100" max="100" value="0" title="Selected finger spread" />' +
                    '</div>' +
                    '<div class="plp-input-row" title="Negative cups the palm; positive fans it open">' +
                        '<span style="align-self:center;font-size:10px;color:var(--text-muted);min-width:38px;">Palm</span>' +
                        '<input type="range" id="hand-state-palm" min="-100" max="100" value="0" title="Palm cup/spread" />' +
                    '</div>' +
                '</div>' +
            '</details>' +
            '<details class="plp-accordion">' +
                '<summary class="plp-accordion-summary">Bone Groups &amp; JSON</summary>' +
                '<div class="plp-section" style="border-bottom:none;">' +
                    '<div class="plp-title">Bone groups (Shift+Click)</div>' +
                    '<div class="plp-input-row">' +
                        '<input type="text" id="plp-group-input" placeholder="e.g. Right arm" autocomplete="off" />' +
                        '<button id="plp-save-group-btn" title="Save selected bones">Save</button>' +
                    '</div>' +
                    '<ul id="plp-group-list" class="plp-list"></ul>' +
                    '<div class="plp-input-row" style="margin-top:8px;">' +
                        '<button id="btn-export-pose-json" title="Export current pose as JSON" style="flex:1;">Export JSON</button>' +
                        '<button id="btn-import-pose-json" title="Import pose or pose library JSON" style="flex:1;">Import JSON</button>' +
                        '<input type="file" id="pose-json-file-input" accept=".json,application/json" style="display:none;" />' +
                    '</div>' +
                '</div>' +
            '</details>' +
            '<div class="bcp-global-row">' +
                '<div class="plp-title">GLOBAL POSITIONING</div>' +
                '<div class="plp-input-row">' +
                    '<button class="bcp-global-btn" id="plp-global-move-btn" style="flex:1;">\u2726 Move</button>' +
                    '<button class="bcp-global-btn" id="plp-global-rotate-btn" style="flex:1;">\u21BB Rotate</button>' +
                '</div>' +
            '</div>';

        document.body.appendChild(panel);
        refreshHandPresetSelect();

        panel.addEventListener("pointerdown", function (e) { e.stopPropagation(); });
        panel.addEventListener("mousedown", function (e) { e.stopPropagation(); });

        document.getElementById("plp-save-group-btn").addEventListener("click", function() {
            var input = document.getElementById("plp-group-input");
            var name = input.value.trim() || ("Group " + Math.floor(Math.random() * 1000));
            saveBoneGroup(name);
            input.value = "";
        });

        document.getElementById("plp-save-pose-btn").addEventListener("click", function() {
            var input = document.getElementById("plp-pose-input");
            var name = input.value.trim() || ("Pose " + Math.floor(Math.random() * 1000));
            saveCurrentPose(name);
            input.value = "";
        });

        document.getElementById("plp-pose-filter").addEventListener("input", function() {
            updatePoseLibraryUI();
        });

        document.getElementById("btn-apply-hand-preset").addEventListener("click", function() {
            applyHandPreset(
                document.getElementById("hand-preset-select")?.value,
                document.getElementById("hand-preset-side")?.value || "both"
            );
        });
        function advancedFingerValue(finger, key) {
            var sideValue = document.getElementById("hand-preset-side")?.value || "both";
            var displaySide = sideValue === "right" ? "right" : "left";
            var state = getAdvancedHandState(displaySide);
            if (finger !== "all") return (state[key] && state[key][finger]) || 0;
            var total = 0;
            HAND_FINGERS.forEach(function (entry) { total += (state[key] && state[key][entry]) || 0; });
            return total / HAND_FINGERS.length;
        }

        function syncAdvancedHandControls() {
            var finger = document.getElementById("hand-state-finger")?.value || "all";
            var curl = document.getElementById("hand-state-curl");
            var spread = document.getElementById("hand-state-spread");
            var palm = document.getElementById("hand-state-palm");
            var sideValue = document.getElementById("hand-preset-side")?.value || "both";
            var displaySide = sideValue === "right" ? "right" : "left";
            var state = getAdvancedHandState(displaySide);
            if (curl) curl.value = Math.round(advancedFingerValue(finger, "curl") * 100);
            if (spread) spread.value = Math.round(advancedFingerValue(finger, "spread") * 100);
            if (palm) palm.value = Math.round((state.palmSpread || 0) * 100);
        }

        function applyAdvancedControlPatch(patch) {
            var result = applyAdvancedHandState(document.getElementById("hand-preset-side")?.value || "both", patch);
            syncAdvancedHandControls();
            return result;
        }

        ["hand-state-finger", "hand-preset-side"].forEach(function (id) {
            document.getElementById(id)?.addEventListener("change", syncAdvancedHandControls);
        });
        document.getElementById("hand-state-curl")?.addEventListener("input", function (event) {
            var finger = document.getElementById("hand-state-finger")?.value || "all";
            var patch = { curl: {} };
            var value = Number(event.target.value) / 100;
            if (finger === "all") HAND_FINGERS.forEach(function (entry) { patch.curl[entry] = value; });
            else patch.curl[finger] = value;
            applyAdvancedControlPatch(patch);
        });
        document.getElementById("hand-state-spread")?.addEventListener("input", function (event) {
            var finger = document.getElementById("hand-state-finger")?.value || "all";
            var patch = { spread: {} };
            var value = Number(event.target.value) / 100;
            if (finger === "all") HAND_FINGERS.forEach(function (entry) { patch.spread[entry] = value; });
            else patch.spread[finger] = value;
            applyAdvancedControlPatch(patch);
        });
        document.getElementById("hand-state-palm")?.addEventListener("input", function (event) {
            applyAdvancedControlPatch({ palmSpread: Number(event.target.value) / 100 });
        });
        ["hand-state-curl", "hand-state-spread", "hand-state-palm"].forEach(function (id) {
            bindPoseHistoryGesture(document.getElementById(id));
        });
        syncAdvancedHandControls();
        window.addEventListener("poser3d:active-item-changed", syncAdvancedHandControls);

        document.getElementById("btn-mirror-pose").addEventListener("click", mirrorPose);
        var exportJsonBtn = document.getElementById("btn-export-pose-json");
        var importJsonBtn = document.getElementById("btn-import-pose-json");
        var importJsonInput = document.getElementById("pose-json-file-input");
        if (exportJsonBtn) {
            exportJsonBtn.addEventListener("click", function () {
                var payload = exportCurrentPoseJSON();
                if (!payload || !window.Poser3DPoseTransfer) return;
                var slug = (currentModelName || "pose").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
                window.Poser3DPoseTransfer.downloadJSON((slug || "pose") + ".poser3d-pose.json", payload);
                if (typeof showStatus === "function") showStatus("Pose JSON exported!");
            });
        }
        if (importJsonBtn && importJsonInput) {
            importJsonBtn.addEventListener("click", function () { importJsonInput.click(); });
            importJsonInput.addEventListener("change", function (e) {
                var file = e.target.files && e.target.files[0];
                e.target.value = "";
                if (!file) return;
                file.text().then(function (text) {
                    var result = importPoseJSON(text);
                    if (typeof showStatus === "function") {
                        showStatus(result.ok ? "Pose JSON imported!" : (result.error || "Invalid pose JSON"), result.ok ? "success" : "error");
                    }
                });
            });
        }

        document.getElementById("plp-global-move-btn").addEventListener("click", function() {
            toggleGlobalMove("translate");
        });
        document.getElementById("plp-global-rotate-btn").addEventListener("click", function() {
            toggleGlobalMove("rotate");
        });

        // Populate built-ins immediately. Model activation can finish before
        // the panel exists, and the pose tab previously stayed empty until the
        // user typed in the filter or changed another library control.
        updatePoseLibraryUI();
    }

    function toggleGlobalMove(mode) {
        if (lockedObjectBlocked()) return;
        if (isGlobalMoveEnabled && globalMoveMode === mode) {
            // Disable if already in the same mode
            isGlobalMoveEnabled = false;
        } else {
            isGlobalMoveEnabled = true;
            globalMoveMode = mode;
        }
        
        var btnMove = document.getElementById("plp-global-move-btn");
        var btnRot  = document.getElementById("plp-global-rotate-btn");
        
        if (btnMove) btnMove.classList.toggle("active", isGlobalMoveEnabled && globalMoveMode === "translate");
        if (btnRot)  btnRot.classList.toggle("active",  isGlobalMoveEnabled && globalMoveMode === "rotate");

        if (isGlobalMoveEnabled) {
            if (activeItem && activeItem.root && transformCtrl) {
                transformCtrl.attach(activeItem.root);
                transformCtrl.setMode(globalMoveMode);
                if (typeof showStatus === "function") 
                    showStatus("Whole-character " + (mode === "translate" ? "Move" : "Rotate") + " mode");
            }
        } else {
            if (selectedBone && transformCtrl) {
                transformCtrl.attach(selectedBone);
                transformCtrl.setMode(currentMode);
            } else if (transformCtrl) {
                transformCtrl.detach();
            }
            if (typeof showStatus === "function") showStatus("Returning to bone mode");
        }
    }

    function toggleUIVisibility() {
        isUIVisible = !isUIVisible;
        var ids = ["bone-control-panel", "pose-library-panel", "skeleton-badge", "bone-label", "layout-adjuster"];
        ids.forEach(function(id) {
            var el = document.getElementById(id);
            if (el) el.classList.toggle("ui-hidden", !isUIVisible);
        });
        if (typeof showStatus === "function") showStatus("Interface " + (isUIVisible ? "visible" : "hidden (press H to restore)"));
    }

    function updatePoseLibraryUI() {
        var panel = document.getElementById("pose-library-panel");
        if (!panel) return;

        // Reveal the panel only when the POSE tab is active
        if (isSkeletonActive && currentSkeletonTab === "pose") {
            collapseLensForCompactPanels();
            panel.classList.add("active");
        } else {
            panel.classList.remove("active");
        }
        var posesHeaderBtn = document.getElementById("btn-poses-toggle");
        if (posesHeaderBtn) {
            posesHeaderBtn.setAttribute("aria-pressed", String(panel.classList.contains("active") && !panel.classList.contains("plp-user-hidden")));
        }

        var gList = document.getElementById("plp-group-list");
        var pList = document.getElementById("plp-pose-list");
        if (!gList || !pList) return;

        gList.innerHTML = "";
        pList.innerHTML = "";

        if (currentModelName) {
            var groups = savedGroups[currentModelName] || {};
            Object.keys(groups).forEach(function(gName) {
                var li = document.createElement("li");
                var nameSpan = document.createElement("span");
                nameSpan.className = "plp-item-name";
                nameSpan.title = gName;
                nameSpan.textContent = gName;
                var selectBtn = document.createElement("button");
                selectBtn.className = "plp-btn plp-apply";
                selectBtn.textContent = "Select";
                selectBtn.addEventListener("click", function() { selectBoneGroup(gName); });
                var delBtn = document.createElement("button");
                delBtn.className = "plp-btn plp-del";
                delBtn.textContent = "X";
                delBtn.addEventListener("click", function() {
                    delete savedGroups[currentModelName][gName];
                    persistData();
                    updatePoseLibraryUI();
                });
                li.appendChild(nameSpan);
                li.appendChild(selectBtn);
                li.appendChild(delBtn);
                gList.appendChild(li);
            });

            var poseFilter = (document.getElementById("plp-pose-filter")?.value || "").trim().toLowerCase();
            var grouped = {};
            Object.keys(BUILTIN_POSES).forEach(function(pName) {
                var preset = BUILTIN_POSES[pName];
                var haystack = (pName + " " + (preset.description || "") + " " + (BUILTIN_POSE_CATEGORIES[pName] || "")).toLowerCase();
                if (poseFilter && haystack.indexOf(poseFilter) === -1) return;
                var category = BUILTIN_POSE_CATEGORIES[pName] || "Built-in";
                if (!grouped[category]) grouped[category] = [];
                grouped[category].push(pName);
            });
            Object.keys(grouped).forEach(function(category) {
                var heading = document.createElement("li");
                heading.className = "plp-category";
                heading.textContent = category;
                pList.appendChild(heading);
                grouped[category].forEach(function(pName) {
                    var preset = BUILTIN_POSES[pName];
                    var li = document.createElement("li");
                    li.className = "plp-builtin-pose";
                    var nameSpan = document.createElement("span");
                    nameSpan.className = "plp-item-name";
                    nameSpan.title = preset.description || "Built-in pose";
                    nameSpan.textContent = pName;
                    var applyBtn = document.createElement("button");
                    applyBtn.className = "plp-btn plp-apply";
                    applyBtn.textContent = "Apply";
                    applyBtn.addEventListener("click", function() { applyBuiltinPose(pName); });
                    li.appendChild(nameSpan);
                    li.appendChild(applyBtn);
                    pList.appendChild(li);
                });
            });

            var poses = savedPoses[currentModelName] || {};
            if (Object.keys(poses).length > 0) {
                var savedHeading = document.createElement("li");
                savedHeading.className = "plp-category";
                savedHeading.textContent = "Saved poses";
                pList.appendChild(savedHeading);
            }
            Object.keys(poses).forEach(function(pName) {
                var li = document.createElement("li");
                var nameSpan = document.createElement("span");
                nameSpan.className = "plp-item-name";
                nameSpan.title = pName;
                nameSpan.textContent = pName;
                var applyBtn = document.createElement("button");
                applyBtn.className = "plp-btn plp-apply";
                applyBtn.textContent = "Apply";
                applyBtn.addEventListener("click", function() { applyPose(pName); });
                var delBtn = document.createElement("button");
                delBtn.className = "plp-btn plp-del";
                delBtn.textContent = "X";
                delBtn.addEventListener("click", function() {
                    delete savedPoses[currentModelName][pName];
                    persistData();
                    updatePoseLibraryUI();
                });
                li.appendChild(nameSpan);
                li.appendChild(applyBtn);
                li.appendChild(delBtn);
                pList.appendChild(li);
            });
        }
    }

    function metadataNumber(value) {
        return +value.toFixed(5);
    }

    function vectorMetadata(vector) {
        return [metadataNumber(vector.x), metadataNumber(vector.y), metadataNumber(vector.z)];
    }

    function quaternionMetadata(quaternion) {
        return [
            metadataNumber(quaternion.x),
            metadataNumber(quaternion.y),
            metadataNumber(quaternion.z),
            metadataNumber(quaternion.w)
        ];
    }

    function getPoseMetadata() {
        if (!isSkeletonActive || skeletonBones.length === 0) {
            return { active: false, bone_count: 0, bones: [] };
        }
        return {
            active: true,
            model: currentModelName,
            bone_count: skeletonBones.length,
            ik_enabled: isIKEnabled,
            bones: skeletonBones.map(function (bone) {
                return {
                    name: bone.name || bone.uuid,
                    parent: bone.parent && bone.parent.isBone ? (bone.parent.name || bone.parent.uuid) : null,
                    position: vectorMetadata(bone.position),
                    quaternion: quaternionMetadata(bone.quaternion),
                    scale: vectorMetadata(bone.scale)
                };
            })
        };
    }

    function applyPoseMetadata(rig) {
        if (!rig || !Array.isArray(rig.bones) || skeletonBones.length === 0) return false;
        var byName = new Map(skeletonBones.map(function (bone) { return [bone.name || bone.uuid, bone]; }));
        var applied = 0;
        rig.bones.forEach(function (data) {
            var bone = byName.get(data.name);
            if (!bone) return;
            if (Array.isArray(data.position) && data.position.length >= 3) bone.position.fromArray(data.position.slice(0, 3));
            if (Array.isArray(data.quaternion) && data.quaternion.length >= 4) bone.quaternion.fromArray(data.quaternion.slice(0, 4));
            if (Array.isArray(data.scale) && data.scale.length >= 3) bone.scale.fromArray(data.scale.slice(0, 3));
            applied++;
        });
        if (!applied) return false;
        if (currentModel) currentModel.updateMatrixWorld(true);
        skeletonBones.forEach(function (bone) { bone.updateMatrixWorld(true); });
        forceSkeletonUpdate();
        invalidateAdvancedHandBaselines();
        if (selectedBone) updateSlidersFromBone();
        return true;
    }

    function exportCurrentPoseJSON(name) {
        if (!window.Poser3DPoseTransfer || skeletonBones.length === 0) return null;
        var bones = {};
        skeletonBones.forEach(function (bone) {
            bones[bone.name || bone.uuid] = {
                pos: [bone.position.x, bone.position.y, bone.position.z],
                rot: [bone.rotation.x, bone.rotation.y, bone.rotation.z, bone.rotation.order || "XYZ"],
                scl: [bone.scale.x, bone.scale.y, bone.scale.z]
            };
        });
        var poseRig = typeof activeItem !== "undefined" && activeItem ? activeItem.humanoidRig : null;
        return window.Poser3DPoseTransfer.buildSinglePosePayload(name || currentModelName || "Custom pose", bones, poseRig);
    }

    function exportPoseLibraryJSON() {
        if (!window.Poser3DPoseTransfer) return null;
        var modelPoses = (currentModelName && savedPoses[currentModelName]) ? savedPoses[currentModelName] : {};
        var convertedPoses = {};
        Object.keys(modelPoses).forEach(function (poseName) {
            var raw = modelPoses[poseName] || {};
            var bones = {};
            Object.keys(raw).forEach(function (boneName) {
                var entry = raw[boneName];
                if (!entry) return;
                bones[boneName] = {
                    pos: [entry.px || 0, entry.py || 0, entry.pz || 0],
                    rot: [entry.rx || 0, entry.ry || 0, entry.rz || 0, entry.order || "XYZ"],
                    scl: [entry.sx ?? 1, entry.sy ?? 1, entry.sz ?? 1]
                };
            });
            if (Object.keys(bones).length) convertedPoses[poseName] = bones;
        });
        var modelGroups = (currentModelName && savedGroups[currentModelName]) ? savedGroups[currentModelName] : {};
        return window.Poser3DPoseTransfer.buildLibraryPayload(convertedPoses, modelGroups);
    }

    function importPoseJSON(payload, options) {
        options = options || {};
        if (!window.Poser3DPoseTransfer) return { ok: false, reason: "transfer-unavailable", error: "Pose transfer helper is not loaded." };
        var parsed = window.Poser3DPoseTransfer.parseAndValidate(payload);
        if (!parsed.ok) return parsed;

        if (parsed.kind === "pose") {
            if (lockedObjectBlocked()) return { ok: false, reason: "object-locked", error: "Selected object is locked." };
            if (skeletonBones.length === 0) return { ok: false, reason: "no-skeleton", error: "No active skeleton." };
            var byName = new Map(skeletonBones.map(function (bone) { return [bone.name || bone.uuid, bone]; }));
            var applied = 0;
            var transferMethod = "exact";
            var rawNames = parsed.bones ? Object.keys(parsed.bones) : [];
            var rawMatches = rawNames.filter(function (boneName) { return byName.has(boneName); }).length;
            var rawCoverage = rawNames.length ? rawMatches / rawNames.length : 0;
            var poseRig = typeof activeItem !== "undefined" && activeItem ? activeItem.humanoidRig : null;
            var currentSignature = (poseRig && window.Poser3DPoseTransfer?.computeRigSignature)
                ? window.Poser3DPoseTransfer.computeRigSignature(poseRig)
                : null;
            var rigCompatible = Boolean(
                parsed.bones &&
                rawCoverage >= 0.99 &&
                (
                    (parsed.rig_signature && currentSignature && parsed.rig_signature === currentSignature) ||
                    (!parsed.rig_signature && options.exact === true)
                )
            );
            if (parsed.canonical && poseRig && !rigCompatible) {
                var canonicalResult = window.Poser3DPoseTransfer.applyCanonicalPose(poseRig, parsed.canonical);
                if (canonicalResult.ok) {
                    applied = canonicalResult.applied;
                    transferMethod = "canonical";
                }
            }
            if (!applied && parsed.bones) {
                rawNames.forEach(function (boneName) {
                    var bone = byName.get(boneName);
                    var data = parsed.bones[boneName];
                    if (!bone || !data) return;
                    bone.position.set(data.pos[0], data.pos[1], data.pos[2]);
                    bone.rotation.set(data.rot[0], data.rot[1], data.rot[2], data.rot[3] || "XYZ");
                    bone.scale.set(data.scl[0], data.scl[1], data.scl[2]);
                    bone.updateMatrixWorld(true);
                    applied++;
                });
                transferMethod = "exact";
            }
            if (!applied) return { ok: false, reason: "no-matching-bones", error: "No bone names or canonical slots matched the active skeleton." };
            if (options.saveAs && currentModelName) {
                saveCurrentPose(String(options.saveAs));
            }
            invalidateAdvancedHandBaselines();
            propagateBoneChange();
            syncIKTargets();
            updateSlidersFromBone();
            if (typeof window.Poser3DSceneChanged === "function") window.Poser3DSceneChanged();
            return { ok: true, kind: "pose", name: parsed.name, applied_bones: applied, method: transferMethod };
        }

        if (parsed.kind === "library") {
            var targetModel = currentModelName || "default";
            if (!savedPoses[targetModel]) savedPoses[targetModel] = {};
            if (!savedGroups[targetModel]) savedGroups[targetModel] = {};
            var poseCount = 0;
            Object.keys(parsed.poses).forEach(function (poseName) {
                var bones = parsed.poses[poseName];
                var internal = {};
                Object.keys(bones).forEach(function (boneName) {
                    var b = bones[boneName];
                    internal[boneName] = {
                        px: b.pos[0], py: b.pos[1], pz: b.pos[2],
                        rx: b.rot[0], ry: b.rot[1], rz: b.rot[2],
                        order: b.rot[3] || "XYZ",
                        sx: b.scl[0], sy: b.scl[1], sz: b.scl[2]
                    };
                });
                savedPoses[targetModel][poseName] = internal;
                poseCount++;
            });
            var groupCount = 0;
            Object.keys(parsed.groups).forEach(function (groupName) {
                savedGroups[targetModel][groupName] = parsed.groups[groupName].slice();
                groupCount++;
            });
            persistData();
            updatePoseLibraryUI();
            return { ok: true, kind: "library", imported_poses: poseCount, imported_groups: groupCount };
        }

        return { ok: false, reason: "unsupported-kind", error: "Unsupported pose payload." };
    }

    function applyEstimatedPose(estimate, options) {
        if (lockedObjectBlocked()) return { ok: false, reason: "object-locked" };
        if (!estimate || !estimate.keypoints || skeletonBones.length === 0) {
            return { ok: false, reason: "No skeleton or keypoints available" };
        }
        options = options || {};
        var mirrored = options.mirrored === true;
        var rawKps = estimate.keypoints;
        var kps = rawKps;
        if (mirrored) {
            kps = {};
            Object.keys(rawKps).forEach(function (kpName) {
                var pt = rawKps[kpName];
                if (!Array.isArray(pt) || pt.length < 3) return;
                var mapped = kpName.startsWith("left_")
                    ? "right_" + kpName.slice(5)
                    : (kpName.startsWith("right_") ? "left_" + kpName.slice(6) : kpName);
                kps[mapped] = [1 - Number(pt[0]), Number(pt[1]), Number(pt[2])];
            });
        }
        var flipDepth = options.flipDepth || {};
        var depthScale = Number.isFinite(Number(options.depthScale)) ? Math.max(0, Math.min(2.5, Number(options.depthScale))) : 1;
        var blendStrength = Number.isFinite(Number(options.strength)) ? Math.max(0, Math.min(1, Number(options.strength))) : 1;
        var allowedBones = (options.regions && window.Poser3DPosePresets?.bonesForRegions)
            ? window.Poser3DPosePresets.bonesForRegions(options.regions)
            : null;
        var hasKp = function (name, minConf) {
            var pt = kps[name];
            return !!(pt && pt.length >= 3 && pt[2] >= (minConf || 0.3));
        };
        var hasUsableLimb = (
            (hasKp("left_elbow", 0.25) && hasKp("left_wrist", 0.25)) ||
            (hasKp("right_elbow", 0.25) && hasKp("right_wrist", 0.25)) ||
            (hasKp("left_knee", 0.25) && hasKp("left_ankle", 0.25)) ||
            (hasKp("right_knee", 0.25) && hasKp("right_ankle", 0.25))
        );
        if (!hasUsableLimb && !hasKp("left_shoulder", 0.25) && !hasKp("right_shoulder", 0.25)) {
            return { ok: false, reason: "No usable pose keypoints detected" };
        }
        if (
            !findSkeletonBone("hips") || !findSkeletonBone("neck") ||
            !findSkeletonBone("shoulder_l") || !findSkeletonBone("shoulder_r") ||
            !findSkeletonBone("foot_l") || !findSkeletonBone("foot_r")
        ) {
            return { ok: false, reason: "Pose matching requires the standard mannequin rig" };
        }

        var useBaseSnapshot = Array.isArray(options.baseSnapshot)
            && options.baseSnapshot.length > 0
            && options.baseSnapshot.every(function (entry) { return entry && entry.bone && skeletonBones.includes(entry.bone); });
        var snapshot = useBaseSnapshot
            ? options.baseSnapshot
            : skeletonBones.map(function (bone) {
                return {
                    bone: bone,
                    pos: bone.position.clone(),
                    quat: bone.quaternion.clone(),
                    scl: bone.scale.clone()
                };
            });
        var restoreSnapshot = function () {
            snapshot.forEach(function (entry) {
                entry.bone.position.copy(entry.pos);
                entry.bone.quaternion.copy(entry.quat);
                entry.bone.scale.copy(entry.scl);
            });
            forceSkeletonUpdate();
        };

        skeletonBones.forEach(function (bone) {
            var orig = originalTransforms[bone.uuid];
            if (orig) {
                bone.position.set(orig.px, orig.py, orig.pz);
                bone.rotation.set(orig.rx, orig.ry, orig.rz, orig.order || "XYZ");
                bone.scale.set(orig.sx, orig.sy, orig.sz);
            }
        });
        reapplyActiveProportions();
        forceSkeletonUpdate();

        var ctx = measurePoseSkeleton();
        if (!ctx) {
            restoreSnapshot();
            return { ok: false, reason: "Pose matching requires the standard mannequin rig" };
        }

        var ls = hasKp("left_shoulder", 0.25) ? kps.left_shoulder : null;
        var rs = hasKp("right_shoulder", 0.25) ? kps.right_shoulder : null;
        var lh = hasKp("left_hip", 0.25) ? kps.left_hip : null;
        var rh = hasKp("right_hip", 0.25) ? kps.right_hip : null;

        var sMidX = ls && rs ? 0.5 * (ls[0] + rs[0]) : (ls ? ls[0] : (rs ? rs[0] : 0.5));
        var sMidY = ls && rs ? 0.5 * (ls[1] + rs[1]) : (ls ? ls[1] : (rs ? rs[1] : 0.3));
        var hMidX = lh && rh ? 0.5 * (lh[0] + rh[0]) : (lh ? lh[0] : (rh ? rh[0] : sMidX));
        var hMidY = lh && rh ? 0.5 * (lh[1] + rh[1]) : (lh ? lh[1] : (rh ? rh[1] : sMidY + 0.28));

        var aspect = (Number(estimate.width) > 0 && Number(estimate.height) > 0)
            ? (Number(estimate.width) / Number(estimate.height))
            : 1;
        var torsoPx = Math.max(0.08, Math.hypot((hMidX - sMidX) * aspect, hMidY - sMidY));
        var pxToWorld = (0.52 * ctx.scale) / torsoPx;
        var hipWorld = boneWorldPosition(findSkeletonBone("hips")) || poseTargetPoint(ctx, [0, 0.9, 0]);

        var toWorldTarget = function (pt, fallbackZ) {
            var dx = (pt[0] - hMidX) * aspect * pxToWorld;
            var dy = (hMidY - pt[1]) * pxToWorld;
            return hipWorld.clone()
                .addScaledVector(ctx.left, dx)
                .addScaledVector(ctx.up, dy)
                .addScaledVector(ctx.forward, (fallbackZ || 0) * ctx.scale);
        };

        var hipsBone = findSkeletonBone("hips");
        var yawRad = THREE.MathUtils.degToRad(Math.max(-75, Math.min(75, (Number(estimate.yaw_deg) || 0) * (mirrored ? -1 : 1))));
        var torsoRotated = false;
        if (hipsBone && Math.abs(yawRad) > 0.03) {
            applyWorldRotationDelta(hipsBone, new THREE.Quaternion().setFromAxisAngle(ctx.up, yawRad * 0.45));
            torsoRotated = true;
        }
        var spineBone = findSkeletonBone("spine") || findSkeletonBone("chest");
        var leanRad = THREE.MathUtils.degToRad(Math.max(-30, Math.min(30, (Number(estimate.torso_lean_deg) || 0) * (mirrored ? -1 : 1))));
        if (spineBone && Math.abs(leanRad) > 0.02) {
            applyWorldRotationDelta(spineBone, new THREE.Quaternion().setFromAxisAngle(ctx.forward, -leanRad * 0.6));
            torsoRotated = true;
        }
        ctx = measurePoseSkeleton() || ctx;

        var appliedLimbs = 0;
        var solveLimb = function (upperName, lowerName, effName, midKpName, endKpName, defaultPole, forwardBias) {
            if (!hasKp(midKpName, 0.25) || !hasKp(endKpName, 0.25)) return;
            var upper = findSkeletonBone(upperName);
            var lower = findSkeletonBone(lowerName);
            var eff = findSkeletonBone(effName);
            if (!upper || !lower || !eff) return;
            var endTarget = toWorldTarget(kps[endKpName], forwardBias);
            var midPt = toWorldTarget(kps[midKpName], forwardBias * 0.5);
            var rootPos = boneWorldPosition(upper);
            var pole = rootPos ? midPt.clone().sub(rootPos).add(defaultPole.clone().multiplyScalar(0.35)) : defaultPole;
            if (pole.lengthSq() < 1e-6) pole = defaultPole;
            if (solveTwoBoneIK(upper, lower, eff, endTarget, pole.normalize())) {
                appliedLimbs++;
            }
        };

        solveLimb("upperarm_l", "forearm_l", "hand_l", "left_elbow", "left_wrist", poseDirection(ctx, [0.5, -0.2, flipDepth.leftArm ? 0.6 : -0.6]), 0.12 * depthScale * (flipDepth.leftArm ? -1 : 1));
        solveLimb("upperarm_r", "forearm_r", "hand_r", "right_elbow", "right_wrist", poseDirection(ctx, [-0.5, -0.2, flipDepth.rightArm ? 0.6 : -0.6]), 0.12 * depthScale * (flipDepth.rightArm ? -1 : 1));
        solveLimb("thigh_l", "shin_l", "foot_l", "left_knee", "left_ankle", poseDirection(ctx, [0.1, 0.0, flipDepth.leftLeg ? -1.0 : 1.0]), 0.04 * depthScale * (flipDepth.leftLeg ? -1 : 1));
        solveLimb("thigh_r", "shin_r", "foot_r", "right_knee", "right_ankle", poseDirection(ctx, [-0.1, 0.0, flipDepth.rightLeg ? -1.0 : 1.0]), 0.04 * depthScale * (flipDepth.rightLeg ? -1 : 1));

        var headBone = findSkeletonBone("head");
        var headRotated = false;
        if (headBone && hasKp("nose", 0.35)) {
            var noseOffset = (kps.nose[0] - sMidX) * aspect * 2.2;
            var headYaw = Math.max(-0.55, Math.min(0.55, -noseOffset));
            if (Math.abs(headYaw) > 0.03) {
                applyWorldRotationDelta(headBone, new THREE.Quaternion().setFromAxisAngle(ctx.up, headYaw));
                headRotated = true;
            }
        }

        if (appliedLimbs === 0 && !torsoRotated && !headRotated) {
            restoreSnapshot();
            return { ok: false, reason: "No limb chains could be solved" };
        }

        if (allowedBones || blendStrength < 0.999) {
            snapshot.forEach(function (entry) {
                var b = entry.bone;
                if (allowedBones && !allowedBones.has(b.name)) {
                    b.position.copy(entry.pos);
                    b.quaternion.copy(entry.quat);
                    b.scale.copy(entry.scl);
                } else if (blendStrength < 0.999) {
                    var solvedPos = b.position.clone();
                    var solvedQuat = b.quaternion.clone();
                    var solvedScl = b.scale.clone();
                    if (!useBaseSnapshot) {
                        b.position.copy(entry.pos).lerp(solvedPos, blendStrength);
                        b.scale.copy(entry.scl).lerp(solvedScl, blendStrength);
                    }
                    b.quaternion.copy(entry.quat).slerp(solvedQuat, blendStrength).normalize();
                }
            });
        }

        invalidateAdvancedHandBaselines();
        propagateBoneChange();
        updateSlidersFromBone();

        if (typeof activeItem !== "undefined" && activeItem) {
            activeItem.poseLabel = "Photo pose (" + (estimate.facing || "front") + ")";
        }
        forceSkeletonUpdate();
        updateSkeletonVisualization();
        if (typeof window.Poser3DSceneChanged === "function") {
            window.Poser3DSceneChanged();
        }
        if (typeof window.Poser3DRequestRender === "function") {
            window.Poser3DRequestRender("photo-pose");
        }
        return {
            ok: true,
            applied_limbs: appliedLimbs,
            yaw_deg: estimate.yaw_deg || 0,
            facing: estimate.facing || "front"
        };
    }

    function withoutHelpers(draw) {
        var objects = [];
        [transformCtrl, skeletonGroup, ikTargetGroup, window.Poser3DAutoposeLite?.getOverlayGroup?.(), window.Poser3DViewportGuides?.getOverlayGroup?.()].forEach(function(obj) {
            if (obj && objects.indexOf(obj) === -1) objects.push(obj);
        });
        var states = objects.map(function(obj) { return obj.visible; });
        objects.forEach(function(obj) { obj.visible = false; });
        try {
            return draw();
        } finally {
            objects.forEach(function(obj, i) { obj.visible = states[i]; });
        }
    }

    function refreshHandPresetSelect() {
        var sel = document.getElementById("hand-preset-select");
        if (!sel) return false;
        var prev = sel.value || "Relaxed";
        var builtinNames = Object.keys(HAND_PRESETS);
        var customMap = window.Poser3DPosePresets?.listCustomHands?.() || {};
        var customNames = Object.keys(customMap);
        sel.innerHTML = "";
        builtinNames.forEach(function (n) {
            var opt = document.createElement("option");
            opt.value = n;
            opt.textContent = n;
            sel.appendChild(opt);
        });
        if (customNames.length > 0) {
            var grp = document.createElement("optgroup");
            grp.label = "Custom Hands";
            customNames.forEach(function (n) {
                var opt = document.createElement("option");
                opt.value = "custom:" + n;
                opt.textContent = n;
                grp.appendChild(opt);
            });
            sel.appendChild(grp);
        }
        if (builtinNames.includes(prev)) {
            sel.value = prev;
        } else if (prev.indexOf("custom:") === 0 && customNames.includes(prev.slice(7))) {
            sel.value = prev;
        } else if (customNames.includes(prev)) {
            sel.value = "custom:" + prev;
        } else if (builtinNames.includes("Relaxed")) {
            sel.value = "Relaxed";
        }
        return true;
    }

    // ============================================================
    // API GLOBAL
    // ============================================================
    window.SkeletonRig = {
        withoutHelpers: withoutHelpers,
        updateFrame: updateSkeletonVisualization,
        hide: hideOverlay,
        show: showOverlay,
        toggle: toggleSkelVisibility,
        setMode: setMode,
        resetAll: resetAllBones,
        getBuiltinPoseNames: function () { return Object.keys(BUILTIN_POSES); },
        applyBuiltinPose: applyBuiltinPose,
        applyEstimatedPose: applyEstimatedPose,
        refreshOriginalTransforms: refreshOriginalTransforms,
        captureBoneSnapshot: function () {
            return skeletonBones.map(function (bone) {
                return {
                    bone: bone,
                    pos: bone.position.clone(),
                    quat: bone.quaternion.clone(),
                    scl: bone.scale.clone()
                };
            });
        },
        applyHandPreset: applyHandPreset,
        refreshHandPresets: refreshHandPresetSelect,
        applyAdvancedHandState: applyAdvancedHandState,
        getAdvancedHandState: getAdvancedHandState,
        solveIKTarget: solveIKTarget,
        solveDynamicIK: solveDynamicIK,
        setIKEnabled: setIKEnabled,
        isIKEnabled: function () { return isIKEnabled; },
        getHandPresetNames: function () { return Object.keys(HAND_PRESETS); },
        mirrorPose: mirrorPose,
        getLastBuiltinPoseValidation: function () { return lastBuiltinPoseValidation; },
        isVisible: function () { return isSkelVisualEnabled; },
        isActive: function () { return isSkeletonActive; },
        isPoseLibraryOpen: function () {
            var panel = document.getElementById("pose-library-panel");
            return Boolean(panel && panel.classList.contains("active") && !panel.classList.contains("plp-user-hidden"));
        },
        setPoseLibraryOpen: function (open) {
            var panel = document.getElementById("pose-library-panel");
            var wantOpen = Boolean(open);
            if (wantOpen) {
                if (panel) panel.classList.remove("plp-user-hidden");
                switchSkeletonTab("pose");
            } else {
                if (panel) panel.classList.add("plp-user-hidden");
                if (currentSkeletonTab === "pose") switchSkeletonTab("bone");
            }
            var btn = document.getElementById("btn-poses-toggle");
            if (btn) btn.setAttribute("aria-pressed", String(wantOpen && Boolean(panel && panel.classList.contains("active"))));
            return Boolean(panel && panel.classList.contains("active") && !panel.classList.contains("plp-user-hidden"));
        },
        selectBone: selectBoneByName,
        getSelectedBoneName: function () { return selectedBone ? selectedBone.name : null; },
        getSelectedBoneNames: function () { return selectedBonesGroup.map(function (bone) { return bone.name; }); },
        getPoseMetadata: getPoseMetadata,
        applyPoseMetadata: applyPoseMetadata,
        refreshControlPanel: function () {
            updateBoneSelector();
            updateSlidersFromBone();
        },
        exportCurrentPoseJSON: exportCurrentPoseJSON,
        exportPoseLibraryJSON: exportPoseLibraryJSON,
        importPoseJSON: importPoseJSON,
        applyAnatomicalLimits: applyAnatomicalLimits,
        setAnatomicalLimitsEnabled: setAnatomicalLimitsEnabled,
        isAnatomicalLimitsEnabled: function () { return isAnatomicalLimitsEnabled; },
        getAnatomicalLimitHitBoneNames: function () {
            var names = [];
            jointHelpers.forEach(function (sphere) {
                var bone = jointToBoneMap.get(sphere);
                if (bone && anatomicalLimitHitBones.has(bone.uuid)) names.push(bone.name);
            });
            return names;
        },
        inspectIKChains: function (bones) {
            return detectIKChains(Array.isArray(bones) ? bones : []).map(function (chain) {
                return {
                    label: chain.label,
                    effector: chain.effector.name || chain.effector.uuid,
                    link_count: chain.links.length
                };
            });
        }
    };

    // ============================================================
    // RENDER INTEGRATION
    // Skeleton visualization is updated by the main render scheduler in
    // modules/bootstrap.js. Keeping a second requestAnimationFrame loop here
    // would defeat dirty/on-demand rendering.
    // ============================================================

    // ============================================================
    // INITIALIZATION
    // ============================================================

    function init() {
        console.log("[SkeletonRig] Module v3 initialized.");
        loadPersistedData();
        setupActiveItemTracking();
        hookIntoClearScene();
        hookIntoObjectRemoval();
        setupEventListeners();
        initStackingManagement();
        createLayoutControls();
        createPoseLibraryPanel();
        var anatomicalToggle = document.getElementById("anatomical-limits-toggle");
        if (anatomicalToggle) {
            anatomicalToggle.addEventListener("change", function () {
                setAnatomicalLimitsEnabled(anatomicalToggle.checked);
            });
        }

        // Keyboard Shortcuts
        window.addEventListener("keydown", function(e) {
            if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
            
            var key = e.key.toLowerCase();
            if (key === "h") {
                toggleUIVisibility();
            } else if (key === "escape") {
                deselectBone();
            }
        });

        if (typeof window.Poser3DRequestRender === "function") {
            window.Poser3DRequestRender("skeleton-rig-init");
        }
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        setTimeout(init, 100);
    }

})();
