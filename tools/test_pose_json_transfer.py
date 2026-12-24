import argparse
import sys

from playwright.sync_api import sync_playwright


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")

    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1200, "height": 850})
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base_url + "/poser3d_ui/index.html?pose-json-transfer=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)
        page.wait_for_function("window.SkeletonRig?.isActive?.() === true", timeout=15000)

        # Apply Walking pose and export JSON
        exported = page.evaluate("""() => {
            window.SkeletonRig.applyBuiltinPose('Walking');
            const payload = window.SkeletonRig.exportCurrentPoseJSON('WalkTest');
            const metaBeforeReset = window.SkeletonRig.getPoseMetadata();
            return { payload, metaBeforeReset };
        }""")
        assert exported["payload"]["schema"] == "poser3d-pose/v2", exported["payload"]
        assert exported["payload"]["name"] == "WalkTest", exported["payload"]

        # Reset to neutral, then import exported JSON back
        roundtrip = page.evaluate("""(payload) => {
            window.SkeletonRig.resetAll();
            const neutral = window.SkeletonRig.getPoseMetadata();
            const imported = window.SkeletonRig.importPoseJSON(payload, { saveAs: 'ImportedWalk' });
            const restored = window.SkeletonRig.getPoseMetadata();
            const library = window.SkeletonRig.exportPoseLibraryJSON();
            return { neutral, imported, restored, library };
        }""", exported["payload"])
        assert roundtrip["imported"]["ok"] is True, roundtrip["imported"]
        assert roundtrip["imported"]["kind"] == "pose", roundtrip["imported"]
        assert roundtrip["restored"]["bones"] == exported["metaBeforeReset"]["bones"], "Restored pose bones should match exported pose"
        assert roundtrip["neutral"]["bones"] != roundtrip["restored"]["bones"], "Neutral pose should differ from Walking"
        assert roundtrip["library"]["schema"] == "poser3d-pose-library/v1", roundtrip["library"]
        assert "ImportedWalk" in roundtrip["library"]["poses"], roundtrip["library"]
        assert roundtrip["imported"]["method"] == "exact", roundtrip["imported"]
        assert exported["payload"]["canonical"]["format"] == "poser3d-canonical-rest-delta/v2", exported["payload"]
        assert len(exported["payload"]["canonical"]["slots"]) >= 20, exported["payload"]["canonical"]

        # Whole-character scene placement/orientation is editor state, not pose
        # data. Moving/rotating/scaling the character root must not leak into the
        # exported canonical hip translation.
        placement = page.evaluate("""() => {
            const root = builtInCharacters()[0].root;
            const before = window.SkeletonRig.exportCurrentPoseJSON('PlacementBefore').canonical.hips_offset;
            const transform = {
                position: root.position.clone(),
                quaternion: root.quaternion.clone(),
                scale: root.scale.clone()
            };
            root.position.x += 1.75;
            root.position.z -= 0.8;
            root.rotation.y += 0.43;
            root.scale.multiplyScalar(1.35);
            root.updateMatrixWorld(true);
            const after = window.SkeletonRig.exportCurrentPoseJSON('PlacementAfter').canonical.hips_offset;
            root.position.copy(transform.position);
            root.quaternion.copy(transform.quaternion);
            root.scale.copy(transform.scale);
            root.updateMatrixWorld(true);
            return { before, after };
        }""")
        placement_error = max(
            abs(a - b) for a, b in zip(placement["before"], placement["after"])
        )
        assert placement_error < 1e-8, {**placement, "error": placement_error}

        # Legacy v1 payloads remain losslessly readable.
        legacy_roundtrip = page.evaluate("""(payload) => {
            const legacy = {
                schema: 'poser3d-pose/v1',
                name: payload.name,
                bones: payload.bones
            };
            window.SkeletonRig.resetAll();
            const imported = window.SkeletonRig.importPoseJSON(legacy);
            return { imported, restored: window.SkeletonRig.getPoseMetadata() };
        }""", exported["payload"])
        assert legacy_roundtrip["imported"]["ok"] is True, legacy_roundtrip["imported"]
        assert legacy_roundtrip["imported"]["method"] == "exact", legacy_roundtrip["imported"]
        assert legacy_roundtrip["restored"]["bones"] == exported["metaBeforeReset"]["bones"], legacy_roundtrip

        # FigureStudio canonical payloads import through the canonical slot path.
        figurestudio_roundtrip = page.evaluate("""(payload) => {
            window.SkeletonRig.resetAll();
            const figurePayload = {
                schema: 'figurestudio.pose',
                version: 1,
                name: 'FigureStudio Walk',
                bones: payload.canonical.slots,
                hipsPosition: payload.canonical.hips_offset
            };
            const imported = window.SkeletonRig.importPoseJSON(figurePayload);
            const rig = builtInCharacters()[0].humanoidRig;
            const serialized = window.Poser3DPoseTransfer.serializeCanonicalPose(rig);
            const angleDeg = (a, b) => {
                const dot = Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]));
                return 2 * Math.acos(dot) * 180 / Math.PI;
            };
            const deltas = Object.keys(payload.canonical.slots)
                .filter((slot) => serialized.slots[slot])
                .map((slot) => angleDeg(payload.canonical.slots[slot], serialized.slots[slot]));
            return { imported, maxCanonicalDeltaDeg: Math.max(...deltas), compared: deltas.length };
        }""", exported["payload"])
        assert figurestudio_roundtrip["imported"]["ok"] is True, figurestudio_roundtrip["imported"]
        assert figurestudio_roundtrip["imported"]["method"] == "canonical", figurestudio_roundtrip["imported"]
        assert figurestudio_roundtrip["compared"] >= 20, figurestudio_roundtrip
        assert figurestudio_roundtrip["maxCanonicalDeltaDeg"] < 0.5, figurestudio_roundtrip

        # Canonical deltas transfer to a Mixamo-style rig whose local bone axes differ.
        cross_rig = page.evaluate("""(payload) => {
            function bone(name, x, y, z, parent) {
                const out = new THREE.Bone();
                out.name = name;
                out.position.set(x, y, z);
                if (parent) parent.add(out);
                return out;
            }
            const root = new THREE.Group();
            root.name = 'pose-transfer-mixamo-fixture';
            const sourceRigForRest = builtInCharacters()[0].humanoidRig;
            const slotBones = {};
            const hips = bone('mixamorig:Hips', 0, 0.9, 0, null);
            slotBones.Hips = hips;
            root.add(hips);
            const spine = bone('mixamorig:Spine', 0, 0.15, 0, hips);
            const spine1 = bone('mixamorig:Spine1', 0, 0.15, 0, spine);
            const spine2 = bone('mixamorig:Spine2', 0, 0.15, 0, spine1);
            const neck = bone('mixamorig:Neck', 0, 0.12, 0, spine2);
            const head = bone('mixamorig:Head', 0, 0.1, 0, neck);
            Object.assign(slotBones, { Spine: spine, Spine1: spine1, Spine2: spine2, Neck: neck, Head: head });
            [-1, 1].forEach((sideSign) => {
                const side = sideSign < 0 ? 'Right' : 'Left';
                const shoulder = bone(`mixamorig:${side}Shoulder`, sideSign * 0.11, 0.08, 0, spine2);
                const arm = bone(`mixamorig:${side}Arm`, sideSign * 0.12, 0, 0, shoulder);
                const forearm = bone(`mixamorig:${side}ForeArm`, sideSign * 0.25, 0, 0, arm);
                const hand = bone(`mixamorig:${side}Hand`, sideSign * 0.25, 0, 0, forearm);
                const thigh = bone(`mixamorig:${side}UpLeg`, sideSign * 0.1, -0.04, 0, hips);
                const shin = bone(`mixamorig:${side}Leg`, 0, -0.42, 0, thigh);
                const foot = bone(`mixamorig:${side}Foot`, 0, -0.42, 0, shin);
                slotBones[`${side}Shoulder`] = shoulder;
                slotBones[`${side}Arm`] = arm;
                slotBones[`${side}ForeArm`] = forearm;
                slotBones[`${side}Hand`] = hand;
                slotBones[`${side}UpLeg`] = thigh;
                slotBones[`${side}Leg`] = shin;
                slotBones[`${side}Foot`] = foot;
            });
            root.updateMatrixWorld(true);
            Object.entries(slotBones).forEach(([slot, entry]) => {
                const sourceBone = sourceRigForRest.getBone(slot);
                const sourceRest = sourceBone && sourceRigForRest.restPoseByUuid[sourceBone.uuid];
                if (!sourceRest || !entry.parent) return;
                entry.parent.updateWorldMatrix(true, false);
                entry.position.copy(entry.parent.worldToLocal(sourceRest.worldPosition.clone()));
            });
            root.updateMatrixWorld(true);

            const bones = [];
            root.traverse((child) => { if (child.isBone) bones.push(child); });
            const desiredWorld = new Map(bones.map((entry) => [entry, entry.getWorldPosition(new THREE.Vector3())]));
            bones.forEach((entry, index) => {
                entry.quaternion.setFromEuler(new THREE.Euler(
                    0.17 + index * 0.11,
                    -0.23 + index * 0.07,
                    0.31 - index * 0.05,
                    'XYZ'
                ));
                root.updateMatrixWorld(true);
                entry.children.filter((child) => child.isBone).forEach((child) => {
                    child.position.copy(entry.worldToLocal(desiredWorld.get(child).clone()));
                });
                root.updateMatrixWorld(true);
            });
            root.rotation.y = Math.PI / 2;
            root.updateMatrixWorld(true);
            const rig = window.Poser3DHumanoidRig.build(root);
            const transferred = window.Poser3DPoseTransfer.applyCanonicalPose(rig, payload.canonical);
            const serialized = window.Poser3DPoseTransfer.serializeCanonicalPose(rig);
            const angleDeg = (a, b) => {
                const dot = Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]));
                return 2 * Math.acos(dot) * 180 / Math.PI;
            };
            const rows = Object.keys(payload.canonical.slots)
                .filter((slot) => serialized.slots[slot])
                .map((slot) => ({ slot, deg: angleDeg(payload.canonical.slots[slot], serialized.slots[slot]) }));
            const basisInverse = (targetRig) => {
                const x = targetRig.charLeftWorld.clone().normalize();
                const y = targetRig.restUpWorld.clone().normalize();
                const z = targetRig.restForwardWorld.clone().normalize();
                return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)).invert();
            };
            const segmentDirection = (targetRig, parentSlot, childSlot) => {
                const parent = targetRig.getBone(parentSlot);
                const child = targetRig.getBone(childSlot);
                if (!parent || !child) return null;
                root.updateMatrixWorld(true);
                builtInCharacters()[0].root.updateMatrixWorld(true);
                const direction = child.getWorldPosition(new THREE.Vector3()).sub(parent.getWorldPosition(new THREE.Vector3()));
                if (direction.lengthSq() < 1e-8) return null;
                return direction.normalize().applyQuaternion(basisInverse(targetRig));
            };
            const sourceRig = sourceRigForRest;
            const segmentPairs = [
                ['LeftArm', 'LeftForeArm'],
                ['LeftForeArm', 'LeftHand'],
                ['RightArm', 'RightForeArm'],
                ['RightForeArm', 'RightHand'],
                ['LeftUpLeg', 'LeftLeg'],
                ['LeftLeg', 'LeftFoot'],
                ['RightUpLeg', 'RightLeg'],
                ['RightLeg', 'RightFoot']
            ];
            const segmentRows = segmentPairs.map(([parentSlot, childSlot]) => {
                const sourceDirection = segmentDirection(sourceRig, parentSlot, childSlot);
                const targetDirection = segmentDirection(rig, parentSlot, childSlot);
                return sourceDirection && targetDirection ? sourceDirection.angleTo(targetDirection) * 180 / Math.PI : 180;
            });
            return {
                requiredMatched: rig.validation.requiredMatched,
                orientationChanged: bones.some((entry) => Math.abs(entry.quaternion.w) < 0.995),
                transferred,
                compared: rows.length,
                maxCanonicalDeltaDeg: Math.max(...rows.map((row) => row.deg)),
                footDeltaDeg: rows.filter((row) => row.slot === 'LeftFoot' || row.slot === 'RightFoot').map((row) => row.deg),
                maxSegmentDirectionDeg: Math.max(...segmentRows),
                segmentRows
            };
        }""", exported["payload"])
        assert cross_rig["requiredMatched"] == 20, cross_rig
        assert cross_rig["orientationChanged"] is True, cross_rig
        assert cross_rig["transferred"]["ok"] is True, cross_rig
        assert cross_rig["compared"] == cross_rig["transferred"]["applied"], cross_rig
        assert cross_rig["compared"] >= 19, cross_rig
        assert cross_rig["maxCanonicalDeltaDeg"] < 0.5, cross_rig
        assert all(delta < 0.5 for delta in cross_rig["footDeltaDeg"]), cross_rig
        assert cross_rig["maxSegmentDirectionDeg"] < 2.0, cross_rig

        # Canonical hip translation is normalized by source leg length, so the
        # same pose produces proportionally scaled displacement on centimeter-
        # and meter-sized rigs instead of copying raw local units.
        hip_scale = page.evaluate("""(payload) => {
            function makeHipRig(scale) {
                function bone(name, x, y, z, parent) {
                    const out = new THREE.Bone();
                    out.name = name;
                    out.position.set(x * scale, y * scale, z * scale);
                    if (parent) parent.add(out);
                    return out;
                }
                const root = new THREE.Group();
                const hips = bone('mixamorig:Hips', 0, 0.9, 0, null);
                root.add(hips);
                const thigh = bone('mixamorig:LeftUpLeg', 0.1, -0.04, 0, hips);
                const shin = bone('mixamorig:LeftLeg', 0, -0.42, 0, thigh);
                bone('mixamorig:LeftFoot', 0, -0.42, 0, shin);
                root.updateMatrixWorld(true);
                return { root, hips, rig: window.Poser3DHumanoidRig.build(root) };
            }
            const small = makeHipRig(1);
            const large = makeHipRig(100);
            const smallBefore = small.hips.position.clone();
            const largeBefore = large.hips.position.clone();
            const smallResult = window.Poser3DPoseTransfer.applyCanonicalPose(small.rig, payload.canonical);
            const largeResult = window.Poser3DPoseTransfer.applyCanonicalPose(large.rig, payload.canonical);
            return {
                smallResult,
                largeResult,
                smallDelta: small.hips.position.clone().sub(smallBefore).length(),
                largeDelta: large.hips.position.clone().sub(largeBefore).length()
            };
        }""", exported["payload"])
        assert hip_scale["smallResult"]["ok"] is True, hip_scale
        assert hip_scale["largeResult"]["ok"] is True, hip_scale
        assert hip_scale["smallDelta"] > 1e-5, hip_scale
        ratio = hip_scale["largeDelta"] / hip_scale["smallDelta"]
        assert 95.0 < ratio < 105.0, {**hip_scale, "ratio": ratio}

        # A canonical payload whose slots do not match must be rejected
        # transactionally rather than leaving only the hips displaced.
        unmatched = page.evaluate("""(payload) => {
            function bone(name, x, y, z, parent) {
                const out = new THREE.Bone();
                out.name = name;
                out.position.set(x, y, z);
                if (parent) parent.add(out);
                return out;
            }
            const root = new THREE.Group();
            const hips = bone('mixamorig:Hips', 0, 0.9, 0, null);
            root.add(hips);
            const thigh = bone('mixamorig:LeftUpLeg', 0.1, -0.04, 0, hips);
            const shin = bone('mixamorig:LeftLeg', 0, -0.42, 0, thigh);
            bone('mixamorig:LeftFoot', 0, -0.42, 0, shin);
            root.updateMatrixWorld(true);
            const rig = window.Poser3DHumanoidRig.build(root);
            const before = hips.position.toArray();
            const result = window.Poser3DPoseTransfer.applyCanonicalPose(rig, {
                format: payload.canonical.format,
                slots: { CanonicallyMissingSlot: [0, 0, 0, 1] },
                hips_offset: [0.4, -0.3, 0.2],
                hips_offset_space: payload.canonical.hips_offset_space
            });
            return { before, after: hips.position.toArray(), result };
        }""", exported["payload"])
        assert unmatched["result"]["ok"] is False, unmatched
        assert unmatched["result"]["reason"] == "no-matching-slots", unmatched
        assert unmatched["after"] == unmatched["before"], unmatched

        # Invalid schema rejection + lock rejection
        checks = page.evaluate("""(payload) => {
            const badJson = window.SkeletonRig.importPoseJSON('{not valid');
            const badSchema = window.SkeletonRig.importPoseJSON({ schema: 'wrong/v0', bones: {} });
            setObjectLocked(builtInCharacters()[0], true);
            const lockedImport = window.SkeletonRig.importPoseJSON(payload);
            setObjectLocked(builtInCharacters()[0], false);
            return { badJson, badSchema, lockedImport };
        }""", exported["payload"])
        assert checks["badJson"]["ok"] is False and checks["badJson"]["reason"] == "invalid-json", checks
        assert checks["badSchema"]["ok"] is False and checks["badSchema"]["reason"] == "unsupported-schema", checks
        assert checks["lockedImport"]["ok"] is False and checks["lockedImport"]["reason"] == "object-locked", checks

        assert not errors, f"Console/page errors: {errors}"
        browser.close()
    print("test_pose_json_transfer OK")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"FAILED: {exc}", file=sys.stderr)
        raise
