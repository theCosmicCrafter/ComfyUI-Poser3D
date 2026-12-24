import argparse
import json

from playwright.sync_api import sync_playwright


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")
    errors = []

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1000, "height": 760})
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base_url + "/poser3d_ui/index.html?humanoid-rig=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)

        result = page.evaluate("""() => {
            const api = window.Poser3DHumanoidRig;
            function captureLocal(root) {
                const out = {};
                root.traverse((obj) => {
                    if (!obj.isBone) return;
                    out[obj.name] = {
                        p: obj.position.toArray(),
                        q: obj.quaternion.toArray(),
                        s: obj.scale.toArray()
                    };
                });
                return out;
            }
            function maxTransformDiff(before, after) {
                let position = 0;
                let quaternion = 0;
                let scale = 0;
                Object.keys(before).forEach((name) => {
                    const a = before[name];
                    const b = after[name] || { p: [0, 0, 0], q: [0, 0, 0, 1], s: [1, 1, 1] };
                    for (let i = 0; i < 3; i += 1) {
                        position = Math.max(position, Math.abs(a.p[i] - b.p[i]));
                        scale = Math.max(scale, Math.abs(a.s[i] - b.s[i]));
                    }
                    for (let i = 0; i < 4; i += 1) quaternion = Math.max(quaternion, Math.abs(a.q[i] - b.q[i]));
                });
                return { position, quaternion, scale };
            }
            function canonicalRoundTrip(rig, slot) {
                const bone = rig.getBone(slot);
                const original = bone.quaternion.clone();
                const canonical = rig.adapter.getCanonicalWorldQuaternion(slot, bone, new THREE.Quaternion());
                rig.adapter.setBoneFromCanonicalWorldQuaternion(slot, bone, canonical);
                bone.updateMatrixWorld(true);
                return original.angleTo(bone.quaternion);
            }
            function makeFixture() {
                const root = new THREE.Group();
                root.name = 'humanoid-rig-fixture';
                const bones = {};
                function add(slot, parent, position, useMixamoPrefix = true) {
                    const bone = new THREE.Bone();
                    bone.name = useMixamoPrefix ? `mixamorig:${slot}` : slot;
                    bone.position.fromArray(position);
                    if (parent) parent.add(bone);
                    else root.add(bone);
                    bones[slot] = bone;
                    return bone;
                }
                add('Hips', null, [0, 1, 0]);
                add('Spine', bones.Hips, [0, 0.12, 0]);
                add('Spine1', bones.Spine, [0, 0.14, 0]);
                add('Spine2', bones.Spine1, [0, 0.15, 0]);
                add('Neck', bones.Spine2, [0, 0.11, 0]);
                add('Head', bones.Neck, [0, 0.12, 0]);
                ['Left', 'Right'].forEach((side) => {
                    const sign = side === 'Left' ? 1 : -1;
                    add(`${side}Shoulder`, bones.Spine2, [sign * 0.10, 0.06, 0]);
                    add(`${side}Arm`, bones[`${side}Shoulder`], [sign * 0.18, -0.02, 0]);
                    add(`${side}ForeArm`, bones[`${side}Arm`], [sign * 0.24, -0.02, 0]);
                    add(`${side}Hand`, bones[`${side}ForeArm`], [sign * 0.22, -0.01, 0]);
                    add(`${side}UpLeg`, bones.Hips, [sign * 0.10, -0.04, 0]);
                    add(`${side}Leg`, bones[`${side}UpLeg`], [0, -0.43, 0]);
                    add(`${side}Foot`, bones[`${side}Leg`], [0, -0.41, 0]);
                    add(`${side}ToeBase`, bones[`${side}Foot`], [0, -0.07, 0.12]);
                    ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'].forEach((finger, fingerIndex) => {
                        let parent = bones[`${side}Hand`];
                        for (let joint = 1; joint <= 3; joint += 1) {
                            parent = add(`${side}Hand${finger}${joint}`, parent, [sign * 0.018, fingerIndex * 0.001, 0.006]);
                        }
                    });
                });
                root.updateMatrixWorld(true);
                return { root, bones };
            }
            function makeManualFixture() {
                const root = new THREE.Group();
                root.name = 'manual-humanoid-fixture';
                const bones = {};
                function add(name, parent, position) {
                    const bone = new THREE.Bone();
                    bone.name = name;
                    bone.position.fromArray(position);
                    if (parent) parent.add(bone);
                    else root.add(bone);
                    bones[name] = bone;
                    return bone;
                }
                add('RootPelvisX', null, [0, 1, 0]);
                add('NeckX', bones.RootPelvisX, [0, 0.45, 0]);
                add('HeadX', bones.NeckX, [0, 0.13, 0]);
                add('UpperArmOddL', bones.RootPelvisX, [0.24, 0.42, 0]);
                add('ForeArmOddL', bones.UpperArmOddL, [0.22, 0, 0]);
                add('HandOddL', bones.ForeArmOddL, [0.20, 0, 0]);
                add('UpperArmOddR', bones.RootPelvisX, [-0.24, 0.42, 0]);
                add('ForeArmOddR', bones.UpperArmOddR, [-0.22, 0, 0]);
                add('HandOddR', bones.ForeArmOddR, [-0.20, 0, 0]);
                add('LeftForeArm', root, [9, 9, 9]);
                root.updateMatrixWorld(true);
                return { root, bones };
            }

            function makeConstructorFixture() {
                const root = new THREE.Group();
                const bone = new THREE.Bone();
                bone.name = 'constructor';
                bone.position.set(0, 1, 0);
                root.add(bone);
                root.updateMatrixWorld(true);
                return { root, bone };
            }

            function makeDuplicateBoneFixture() {
                const root = new THREE.Group();
                const hips = new THREE.Bone();
                hips.name = 'Hips';
                root.add(hips);
                const first = new THREE.Bone();
                first.name = 'LeftArm';
                first.position.set(0.2, 0.2, 0);
                hips.add(first);
                const firstChild = new THREE.Bone();
                firstChild.name = 'LeftForeArm';
                firstChild.position.set(0.2, 0, 0);
                first.add(firstChild);
                const second = new THREE.Bone();
                second.name = 'LeftArm';
                second.position.set(-0.2, 0.2, 0);
                hips.add(second);
                root.updateMatrixWorld(true);
                return { root, first, second };
            }

            function makeArmatureRootFixture() {
                const root = new THREE.Group();
                const armatureRoot = new THREE.Bone();
                armatureRoot.name = 'root';
                root.add(armatureRoot);
                const pelvis = new THREE.Bone();
                pelvis.name = 'pelvis';
                pelvis.position.set(0, 1, 0);
                armatureRoot.add(pelvis);
                root.updateMatrixWorld(true);
                return { root, armatureRoot, pelvis };
            }

            const item = builtInCharacters()[0];
            const builtIn = api.build(item.root, item.boneMap || {});
            const before = captureLocal(item.root);
            Object.values(builtIn.slots).slice(0, 8).forEach((bone, index) => {
                bone.position.x += 0.01 + index * 0.001;
                bone.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.07 + index * 0.01));
            });
            item.root.updateMatrixWorld(true);
            const appliedCount = builtIn.applyRestPose();
            const roundtrip = maxTransformDiff(before, captureLocal(item.root));
            const slotNames = {};
            ['Hips', 'Spine', 'Spine2', 'Neck', 'Head', 'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand', 'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftHandThumb1', 'RightHandPinky3'].forEach((slot) => {
                slotNames[slot] = builtIn.getBone(slot)?.name || null;
            });

            const fixture = makeFixture();
            fixture.bones.LeftArm.quaternion.setFromEuler(new THREE.Euler(0.2, -0.15, 0.35));
            fixture.root.updateMatrixWorld(true);
            const mixamo = api.build(fixture.root, {});
            const mixamoRoundTrip = canonicalRoundTrip(mixamo, 'LeftArm');
            const mixamoFrameLengths = Object.values(mixamo.frames).map((frame) => frame.canonicalRestWorldQuat.length());
            const unscaledLeftArmRotation = api.extractWorldRotationQuat(fixture.bones.LeftArm, new THREE.Quaternion());

            fixture.root.scale.set(2, 0.5, 1.5);
            fixture.root.quaternion.setFromEuler(new THREE.Euler(0.12, -0.28, 0.18));
            fixture.root.updateMatrixWorld(true);
            const scaled = api.build(fixture.root, {});
            const scaledRoundTrip = canonicalRoundTrip(scaled, 'LeftArm');
            const scaledLeftArmRotation = api.extractWorldRotationQuat(fixture.bones.LeftArm, new THREE.Quaternion());
            const expectedScaledRotation = fixture.root.quaternion.clone().multiply(unscaledLeftArmRotation).normalize();
            const scaledRotationError = expectedScaledRotation.angleTo(scaledLeftArmRotation);
            const scaledFrameLengths = Object.values(scaled.frames).map((frame) => frame.canonicalRestWorldQuat.length());

            const manualFixture = makeManualFixture();
            const manualBase = api.build(manualFixture.root, {});
            const manualInitialRest = captureLocal(manualFixture.root);
            manualFixture.root.position.set(0.4, 0.1, -0.2);
            manualFixture.root.quaternion.setFromEuler(new THREE.Euler(0, 0.3, 0));
            manualFixture.bones.ForeArmOddL.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.4));
            manualFixture.root.updateMatrixWorld(true);
            const manualBeforeRemap = captureLocal(manualFixture.root);
            const manualRootBefore = {
                p: manualFixture.root.position.toArray(),
                q: manualFixture.root.quaternion.toArray(),
                s: manualFixture.root.scale.toArray()
            };
            const manualMap = {
                hips: 'RootPelvisX',
                neck: 'NeckX',
                head: 'HeadX',
                left_shoulder: 'UpperArmOddL',
                left_elbow: 'ForeArmOddL',
                left_wrist: 'HandOddL',
                right_shoulder: 'UpperArmOddR',
                right_elbow: 'ForeArmOddR',
                right_wrist: 'HandOddR'
            };
            const manual = api.remap(manualBase, manualMap);
            const manualRemapDiff = maxTransformDiff(manualBeforeRemap, captureLocal(manualFixture.root));
            manual.applyRestPose();
            const manualRestDiff = maxTransformDiff(manualInitialRest, captureLocal(manualFixture.root));

            const integratedBefore = captureLocal(item.root);
            window.Poser3DBoneMapping.set(item, { left_elbow: 'forearm_l' });
            const integratedRemapDiff = maxTransformDiff(integratedBefore, captureLocal(item.root));

            const constructorFixture = makeConstructorFixture();
            const constructorRig = api.build(constructorFixture.root, {});
            const constructorOriginal = constructorFixture.bone.quaternion.clone();
            constructorFixture.bone.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.5));
            constructorFixture.root.updateMatrixWorld(true);
            const constructorApplied = constructorRig.applyRestPose();
            const constructorRestoreError = constructorOriginal.angleTo(constructorFixture.bone.quaternion);

            const duplicateFixture = makeDuplicateBoneFixture();
            const duplicateRig = api.build(duplicateFixture.root, {});
            const duplicateFirstOriginal = duplicateFixture.first.quaternion.clone();
            const duplicateSecondOriginal = duplicateFixture.second.quaternion.clone();
            duplicateFixture.first.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.2));
            duplicateFixture.second.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -0.3));
            duplicateFixture.root.updateMatrixWorld(true);
            duplicateRig.applyRestPose();
            const duplicateFirstError = duplicateFirstOriginal.angleTo(duplicateFixture.first.quaternion);
            const duplicateSecondError = duplicateSecondOriginal.angleTo(duplicateFixture.second.quaternion);

            duplicateFixture.first.quaternion.setFromEuler(new THREE.Euler(0.35, 0.1, 0));
            duplicateFixture.second.quaternion.setFromEuler(new THREE.Euler(0, -0.2, 0.45));
            duplicateFixture.root.updateMatrixWorld(true);
            const reassignedDuplicateRig = api.build(duplicateFixture.root, { left_elbow: 'LeftArm' });
            const reassignedFirstRestError = reassignedDuplicateRig.restPoseByUuid[duplicateFixture.first.uuid].worldQuaternion.angleTo(
                api.extractWorldRotationQuat(duplicateFixture.first, new THREE.Quaternion())
            );
            const reassignedSecondRestError = reassignedDuplicateRig.restPoseByUuid[duplicateFixture.second.uuid].worldQuaternion.angleTo(
                api.extractWorldRotationQuat(duplicateFixture.second, new THREE.Quaternion())
            );

            const armatureFixture = makeArmatureRootFixture();
            const armatureRig = api.build(armatureFixture.root, {});
            const rootOnly = new THREE.Bone();
            rootOnly.name = 'root';
            const rootOnlyGroup = new THREE.Group();
            rootOnlyGroup.add(rootOnly);
            rootOnlyGroup.updateMatrixWorld(true);
            const rootOnlyRig = api.build(rootOnlyGroup, {});

            const manualThighFixture = makeArmatureRootFixture();
            manualThighFixture.pelvis.name = 'hip';
            manualThighFixture.root.updateMatrixWorld(true);
            const manualThighRig = api.build(manualThighFixture.root, { left_hip: 'hip' });

            return {
                constants: {
                    canonical: api.CANONICAL_SLOTS.length,
                    required: api.REQUIRED_SLOTS.length,
                    fingers: api.FINGER_SLOTS.length
                },
                builtIn: {
                    summary: builtIn.summary(),
                    slotNames,
                    appliedCount,
                    roundtrip,
                    integratedSummary: item.humanoidRig?.summary() || null,
                    forward: builtIn.restForwardWorld.toArray(),
                    up: builtIn.restUpWorld.toArray(),
                    fingerChainLengths: builtIn.appendageChains.fingers.left_index,
                    spineLengths: builtIn.restSpineLengths,
                    restArm: builtIn.restLimbLengths.leftArm
                },
                mixamo: {
                    summary: mixamo.summary(),
                    roundtrip: mixamoRoundTrip,
                    frameLengths: mixamoFrameLengths,
                    restArm: mixamo.restLimbLengths.leftArm,
                    spineLengths: mixamo.restSpineLengths,
                    fingerChainLengths: mixamo.appendageChains.fingers.left_index,
                    toeLengths: mixamo.appendageChains.left_toe,
                    canonicalRotation: mixamo.adapter.getCanonicalWorldQuaternion('LeftArm', mixamo.getBone('LeftArm'), new THREE.Quaternion()).toArray()
                },
                scaled: {
                    summary: scaled.summary(),
                    anomalyCount: scaled.scaleAnomalies.length,
                    roundtrip: scaledRoundTrip,
                    rotationError: scaledRotationError,
                    frameLengths: scaledFrameLengths,
                    firstAnomaly: scaled.scaleAnomalies[0] || null
                },
                manual: {
                    summary: manual.summary(),
                    forearm: manual.getBone('LeftForeArm')?.name || null,
                    wrist: manual.getBone('LeftHand')?.name || null,
                    arm: manual.getBone('LeftArm')?.name || null,
                    remapDiff: manualRemapDiff,
                    restDiff: manualRestDiff,
                    rootAfter: {
                        p: manualFixture.root.position.toArray(),
                        q: manualFixture.root.quaternion.toArray(),
                        s: manualFixture.root.scale.toArray()
                    },
                    rootBefore: manualRootBefore
                },
                integratedRemap: {
                    forearm: item.humanoidRig?.getBone('LeftForeArm')?.name || null,
                    diff: integratedRemapDiff,
                    boneMapCount: Object.keys(item.boneMap || {}).length
                },
                constructorBone: {
                    slotCount: Object.keys(constructorRig.slots).length,
                    applied: constructorApplied,
                    restoreError: constructorRestoreError
                },
                duplicateBones: {
                    slotUuid: duplicateRig.getBone('LeftArm')?.uuid || null,
                    firstUuid: duplicateFixture.first.uuid,
                    secondUuid: duplicateFixture.second.uuid,
                    firstError: duplicateFirstError,
                    secondError: duplicateSecondError,
                    reassignedFirstSlot: reassignedDuplicateRig.boneToSlot.get(duplicateFixture.first) || null,
                    reassignedSecondSlot: reassignedDuplicateRig.boneToSlot.get(duplicateFixture.second) || null,
                    reassignedFirstRestError,
                    reassignedSecondRestError
                },
                armatureRoot: {
                    hipsUuid: armatureRig.getBone('Hips')?.uuid || null,
                    rootUuid: armatureFixture.armatureRoot.uuid,
                    pelvisUuid: armatureFixture.pelvis.uuid,
                    rootOnlyHipsUuid: rootOnlyRig.getBone('Hips')?.uuid || null,
                    rootOnlyUuid: rootOnly.uuid,
                    manualRootHipsUuid: manualThighRig.getBone('Hips')?.uuid || null,
                    manualThighUuid: manualThighRig.getBone('LeftUpLeg')?.uuid || null,
                    manualRootUuid: manualThighFixture.armatureRoot.uuid,
                    manualHipUuid: manualThighFixture.pelvis.uuid
                }
            };
        }""")
        browser.close()

    assert not errors, errors
    assert result["constants"] == {"canonical": 52, "required": 20, "fingers": 30}, result["constants"]

    built_in = result["builtIn"]
    assert built_in["summary"]["matched_count"] == 49, built_in
    assert built_in["summary"]["required_matched"] == 19, built_in
    assert built_in["summary"]["missing_required"] == ["Spine1"], built_in
    assert built_in["summary"]["has_fingers"] is True, built_in
    assert built_in["slotNames"]["Spine2"] == "chest", built_in
    assert built_in["slotNames"]["LeftArm"] == "upperarm_l", built_in
    assert built_in["slotNames"]["LeftForeArm"] == "forearm_l", built_in
    assert built_in["slotNames"]["LeftHandThumb1"] == "lefthandthumb1", built_in
    assert built_in["appliedCount"] >= 49, built_in
    assert built_in["roundtrip"]["position"] < 1e-8, built_in
    assert built_in["roundtrip"]["quaternion"] < 1e-8, built_in
    assert built_in["roundtrip"]["scale"] < 1e-8, built_in
    assert built_in["integratedSummary"]["matched_count"] == 49, built_in
    assert abs(sum(v * v for v in built_in["forward"]) - 1) < 1e-6, built_in
    assert built_in["up"] == [0, 1, 0], built_in
    assert len(built_in["fingerChainLengths"]) == 2, built_in
    assert len(built_in["spineLengths"]) == 3, built_in
    assert all(length > 0 for length in built_in["spineLengths"]), built_in
    assert built_in["restArm"]["upper"] > 0 and built_in["restArm"]["lower"] > 0, built_in

    mixamo = result["mixamo"]
    assert mixamo["summary"]["status"] == "mixamo", mixamo
    assert mixamo["summary"]["matched_count"] == 52, mixamo
    assert mixamo["summary"]["required_matched"] == 20, mixamo
    assert mixamo["roundtrip"] < 1e-7, mixamo
    assert all(abs(length - 1) < 1e-6 for length in mixamo["frameLengths"]), mixamo
    assert mixamo["restArm"]["upper"] > 0.2 and mixamo["restArm"]["lower"] > 0.2, mixamo
    assert len(mixamo["spineLengths"]) == 4, mixamo
    assert len(mixamo["fingerChainLengths"]) == 2, mixamo
    assert len(mixamo["toeLengths"]) == 1, mixamo

    scaled = result["scaled"]
    assert scaled["anomalyCount"] > 0, scaled
    assert scaled["firstAnomaly"]["hasNonUniformScale"] is True, scaled
    assert scaled["roundtrip"] < 1e-6, scaled
    assert scaled["rotationError"] < 1e-6, scaled
    assert all(abs(length - 1) < 1e-6 for length in scaled["frameLengths"]), scaled

    manual = result["manual"]
    assert manual["forearm"] == "ForeArmOddL", manual
    assert manual["wrist"] == "HandOddL", manual
    assert manual["arm"] == "UpperArmOddL", manual
    assert manual["remapDiff"]["position"] < 1e-8, manual
    assert manual["remapDiff"]["quaternion"] < 1e-8, manual
    assert manual["remapDiff"]["scale"] < 1e-8, manual
    assert manual["restDiff"]["position"] < 1e-8, manual
    assert manual["restDiff"]["quaternion"] < 1e-8, manual
    assert manual["restDiff"]["scale"] < 1e-8, manual
    for key in ("p", "q", "s"):
        assert all(abs(a - b) < 1e-8 for a, b in zip(manual["rootBefore"][key], manual["rootAfter"][key])), manual

    integrated = result["integratedRemap"]
    assert integrated["forearm"] == "forearm_l", integrated
    assert integrated["boneMapCount"] == 1, integrated
    assert integrated["diff"]["position"] < 1e-8, integrated
    assert integrated["diff"]["quaternion"] < 1e-8, integrated
    assert integrated["diff"]["scale"] < 1e-8, integrated

    constructor_bone = result["constructorBone"]
    assert constructor_bone["slotCount"] == 0, constructor_bone
    assert constructor_bone["applied"] == 1, constructor_bone
    assert constructor_bone["restoreError"] < 1e-8, constructor_bone

    duplicate_bones = result["duplicateBones"]
    assert duplicate_bones["slotUuid"] == duplicate_bones["firstUuid"], duplicate_bones
    assert duplicate_bones["slotUuid"] != duplicate_bones["secondUuid"], duplicate_bones
    assert duplicate_bones["firstError"] < 1e-8, duplicate_bones
    assert duplicate_bones["secondError"] < 1e-8, duplicate_bones
    assert duplicate_bones["reassignedFirstSlot"] == "LeftForeArm", duplicate_bones
    assert duplicate_bones["reassignedSecondSlot"] == "LeftArm", duplicate_bones
    assert duplicate_bones["reassignedFirstRestError"] < 1e-8, duplicate_bones
    assert duplicate_bones["reassignedSecondRestError"] < 1e-8, duplicate_bones

    armature_root = result["armatureRoot"]
    assert armature_root["hipsUuid"] == armature_root["pelvisUuid"], armature_root
    assert armature_root["hipsUuid"] != armature_root["rootUuid"], armature_root
    assert armature_root["rootOnlyHipsUuid"] == armature_root["rootOnlyUuid"], armature_root
    assert armature_root["manualRootHipsUuid"] == armature_root["manualRootUuid"], armature_root
    assert armature_root["manualThighUuid"] == armature_root["manualHipUuid"], armature_root

    print(json.dumps(result))


if __name__ == "__main__":
    main()
