import argparse

from playwright.sync_api import sync_playwright


def close_enough(actual, expected, tolerance, label, payload):
    assert abs(actual - expected) <= tolerance, f"{label}: expected {expected}, got {actual}; {payload}"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    errors = []

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1100, "height": 800})
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(args.base_url.rstrip("/") + "/poser3d_ui/index.html?proportions=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)

        setup = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            window.__propItem = item;
            function world(slot) {
                const bone = item.humanoidRig.getBone(slot);
                return bone ? bone.getWorldPosition(new THREE.Vector3()) : null;
            }
            function distance(a, b) {
                const pa = world(a);
                const pb = world(b);
                return pa && pb ? pa.distanceTo(pb) : 0;
            }
            function vectorRatio(a, b) {
                return a.map((value, index) => value / (Math.abs(b[index]) > 1e-8 ? b[index] : 1));
            }
            window.__propMeasure = () => {
                const rig = item.humanoidRig;
                const rootScale = item.root.scale.y || 1;
                const normalizedDistance = (a, b) => distance(a, b) / rootScale;
                return {
                    rootScale,
                    rootY: item.root.position.y,
                    upperArm: normalizedDistance('LeftArm', 'LeftForeArm'),
                    foreArm: normalizedDistance('LeftForeArm', 'LeftHand'),
                    thigh: normalizedDistance('LeftUpLeg', 'LeftLeg'),
                    shin: normalizedDistance('LeftLeg', 'LeftFoot'),
                    torso: normalizedDistance('Spine', 'Head'),
                    shoulders: Math.abs(world('LeftArm').x - world('RightArm').x) / rootScale,
                    headScale: rig.getBone('Head').scale.toArray(),
                    upperArmScale: rig.getBone('LeftArm').scale.toArray(),
                    footY: Math.min(...['LeftFoot', 'RightFoot', 'LeftToeBase', 'RightToeBase']
                        .map((slot) => rig.getBone(slot))
                        .filter(Boolean)
                        .map((bone) => bone.getWorldPosition(new THREE.Vector3()).y)),
                    proportions: item.proportions ? { ...item.proportions } : null,
                    panelVisible: !document.getElementById('proportion-section').hidden,
                    rows: document.querySelectorAll('.proportion-row').length
                };
            };
            window.__propSpatialWidth = () => {
                const spatial = window.Poser3DControlPasses.projectObjectSpatial(item, renderCamera, 256, 256);
                return spatial.world_bbox ? spatial.world_bbox.max[0] - spatial.world_bbox.min[0] : 0;
            };
            return {
                api: typeof window.Poser3DProportions?.apply,
                supported: window.Poser3DProportions?.supported?.(item),
                rest: window.__propMeasure()
            };
        }""")
        assert setup["api"] == "function", setup
        assert setup["supported"] is True, setup
        assert setup["rest"]["panelVisible"] is True, setup
        assert setup["rest"]["rows"] == 12, setup
        rest = setup["rest"]

        hidden_check = page.evaluate("""() => {
            const character = window.__propItem;
            const primitive = window.Poser3DPrimitives.add('box', { announce: false, markDirty: false });
            setActiveItem(primitive);
            const hiddenForPrimitive = document.getElementById('proportion-section').hidden;
            setActiveItem(character);
            const visibleForCharacter = !document.getElementById('proportion-section').hidden;
            removeRegistryItem(primitive);
            setActiveItem(character);
            return { hiddenForPrimitive, visibleForCharacter };
        }""")
        assert hidden_check == {"hiddenForPrimitive": True, "visibleForCharacter": True}, hidden_check

        scaled = page.evaluate("""() => {
            const item = window.__propItem;
            window.Poser3DProportions.apply(item, {
                armLength: 1.3,
                legLength: 1.25,
                torsoLength: 1.2,
                headSize: 1.4
            }, { force: true, markDirty: false });
            return window.__propMeasure();
        }""")
        close_enough(scaled["upperArm"] / rest["upperArm"], 1.3, 0.035, "upper arm length", scaled)
        close_enough(scaled["foreArm"] / rest["foreArm"], 1.3, 0.035, "forearm length", scaled)
        close_enough(scaled["thigh"] / rest["thigh"], 1.25, 0.035, "thigh length", scaled)
        close_enough(scaled["shin"] / rest["shin"], 1.25, 0.035, "shin length", scaled)
        close_enough(scaled["torso"] / rest["torso"], 1.2, 0.04, "torso length", scaled)
        assert max(abs(a - b) for a, b in zip(scaled["headScale"], rest["headScale"])) > 0.1, {"rest": rest, "scaled": scaled}
        thickness_probe = page.evaluate("""() => {
            const item = window.__propItem;
            const before = item.humanoidRig.getBone('LeftArm').scale.toArray();
            window.Poser3DProportions.apply(item, { upperArmThickness: 1.4 }, { force: true, markDirty: false });
            const after = item.humanoidRig.getBone('LeftArm').scale.toArray();
            return { before, after, ratios: after.map((value, index) => value / before[index]) };
        }""")
        assert sorted(thickness_probe["ratios"])[1] > 1.15, thickness_probe

        bent_thickness = page.evaluate("""() => {
            const item = window.__propItem;
            const rig = item.humanoidRig;
            window.SkeletonRig.resetAll();
            window.Poser3DProportions.reset(item, { force: true, markDirty: false, preserveManualPositions: false });
            rig.getBone('LeftForeArm').rotation.z += 0.7;
            item.root.updateMatrixWorld(true);
            const before = window.__propMeasure();
            window.Poser3DProportions.apply(item, { upperArmThickness: 1.6 }, { force: true, markDirty: false });
            const after = window.__propMeasure();
            window.SkeletonRig.resetAll();
            window.Poser3DProportions.reset(item, { force: true, markDirty: false, preserveManualPositions: false });
            return { before, after, ratio: after.foreArm / before.foreArm };
        }""")
        close_enough(bent_thickness["ratio"], 1.0, 0.01, "bent forearm length under upper-arm thickness", bent_thickness)

        manual_scale = page.evaluate("""() => {
            const item = window.__propItem;
            const bone = item.humanoidRig.getBone('LeftForeArm');
            window.Poser3DProportions.reset(item, { force: true, markDirty: false, preserveManualPositions: false });
            bone.scale.set(1.11, 1.07, 1.13);
            item.root.updateMatrixWorld(true);
            window.Poser3DProportions.apply(item, { height: 1.2 }, { force: true, markDirty: false });
            const afterHeight = bone.scale.toArray();
            const scene = JSON.parse(JSON.stringify(window.Poser3DSceneMetadata.build('manual-scale-restore')));
            bone.scale.set(1, 1, 1);
            item.root.updateMatrixWorld(true);
            restoreSceneState(scene);
            const restored = bone.scale.toArray();
            window.Poser3DProportions.reset(item, { force: true, markDirty: false, preserveManualPositions: false });
            return { afterHeight, restored, expected: [1.11, 1.07, 1.13] };
        }""")
        for actual, expected in zip(manual_scale["afterHeight"], manual_scale["expected"]):
            close_enough(actual, expected, 0.0002, "manual bone scale survives height edit", manual_scale)
        for actual, expected in zip(manual_scale["restored"], manual_scale["expected"]):
            close_enough(actual, expected, 0.0002, "manual bone scale survives exact restore", manual_scale)

        grounded_legs = page.evaluate("""() => {
            const item = window.__propItem;
            window.SkeletonRig.resetAll();
            window.Poser3DProportions.reset(item, { force: true, markDirty: false, preserveManualPositions: false });
            const before = window.__propMeasure();
            window.Poser3DProportions.apply(item, { legLength: 1.35 }, { force: true, markDirty: false });
            const longer = window.__propMeasure();
            window.Poser3DProportions.apply(item, { legLength: 0.75 }, { force: true, markDirty: false });
            const shorter = window.__propMeasure();
            window.Poser3DProportions.reset(item, { force: true, markDirty: false, preserveManualPositions: false });
            return { before, longer, shorter };
        }""")
        close_enough(grounded_legs["longer"]["footY"], grounded_legs["before"]["footY"], 0.005, "longer legs foot grounding", grounded_legs)
        close_enough(grounded_legs["shorter"]["footY"], grounded_legs["before"]["footY"], 0.005, "shorter legs foot grounding", grounded_legs)
        assert grounded_legs["longer"]["rootY"] > grounded_legs["before"]["rootY"] + 0.05, grounded_legs
        assert grounded_legs["shorter"]["rootY"] < grounded_legs["longer"]["rootY"] - 0.05, grounded_legs

        repeated_reset_grounding = page.evaluate("""() => {
            const item = window.__propItem;
            window.SkeletonRig.resetAll();
            window.Poser3DProportions.reset(item, { force: true, markDirty: false, preserveManualPositions: false });
            window.Poser3DProportions.apply(item, { legLength: 0.9 }, { force: true, markDirty: false });
            const before = window.__propMeasure();
            window.SkeletonRig.resetAll();
            const first = window.__propMeasure();
            window.SkeletonRig.resetAll();
            const second = window.__propMeasure();
            window.Poser3DProportions.reset(item, { force: true, markDirty: false, preserveManualPositions: false });
            return { before, first, second };
        }""")
        close_enough(repeated_reset_grounding["first"]["footY"], repeated_reset_grounding["before"]["footY"], 0.0002, "first reset foot grounding", repeated_reset_grounding)
        close_enough(repeated_reset_grounding["second"]["footY"], repeated_reset_grounding["before"]["footY"], 0.0002, "repeated reset foot grounding", repeated_reset_grounding)
        close_enough(repeated_reset_grounding["second"]["rootY"], repeated_reset_grounding["before"]["rootY"], 0.0002, "repeated reset root height stability", repeated_reset_grounding)

        reset_hip_edit = page.evaluate("""() => {
            const item = window.__propItem;
            const hips = item.humanoidRig.getBone('Hips');
            window.SkeletonRig.resetAll();
            window.Poser3DProportions.reset(item, { force: true, markDirty: false, preserveManualPositions: false });
            window.Poser3DProportions.apply(item, { legLength: 0.9 }, { force: true, markDirty: false });
            const before = window.__propMeasure();
            hips.position.y += 0.035;
            item.root.updateMatrixWorld(true);
            const edited = window.__propMeasure();
            window.SkeletonRig.resetAll();
            const afterReset = window.__propMeasure();
            window.Poser3DProportions.reset(item, { force: true, markDirty: false, preserveManualPositions: false });
            return { before, edited, afterReset };
        }""")
        assert reset_hip_edit["edited"]["footY"] > reset_hip_edit["before"]["footY"] + 0.02, reset_hip_edit
        close_enough(reset_hip_edit["afterReset"]["footY"], reset_hip_edit["before"]["footY"], 0.0002, "reset hip edit foot restoration", reset_hip_edit)
        close_enough(reset_hip_edit["afterReset"]["rootY"], reset_hip_edit["before"]["rootY"], 0.0002, "reset hip edit root restoration", reset_hip_edit)

        crouch_reset_grounding = page.evaluate("""() => {
            const item = window.__propItem;
            window.Poser3DProportions.reset(item, { force: true, markDirty: false, preserveManualPositions: false });
            window.SkeletonRig.applyBuiltinPose('Crouching');
            const crouch = window.__propMeasure();
            window.Poser3DProportions.apply(item, { legLength: 1.2 }, { force: true, markDirty: false });
            const scaled = window.__propMeasure();
            window.SkeletonRig.resetAll();
            const afterReset = window.__propMeasure();
            const spatial = window.Poser3DControlPasses.projectObjectSpatial(item, renderCamera, 64, 64);
            const bboxMinY = spatial.world_bbox ? spatial.world_bbox.min[1] : null;
            window.Poser3DProportions.reset(item, { force: true, markDirty: false, preserveManualPositions: false });
            return { crouch, scaled, afterReset, bboxMinY };
        }""")
        close_enough(crouch_reset_grounding["scaled"]["footY"], crouch_reset_grounding["crouch"]["footY"], 0.005, "crouched leg scaling foot grounding", crouch_reset_grounding)
        close_enough(crouch_reset_grounding["afterReset"]["footY"], crouch_reset_grounding["crouch"]["footY"], 0.005, "crouch reset foot restoration", crouch_reset_grounding)
        close_enough(crouch_reset_grounding["bboxMinY"], 0, 0.001, "crouch reset mesh floor contact", crouch_reset_grounding)

        legacy_thickness = page.evaluate("""() => {
            const item = window.__propItem;
            window.Poser3DProportions.reset(item, { force: true, markDirty: false });
            window.Poser3DProportions.apply(item, { limbThickness: 1.4 }, { force: true, replace: true, markDirty: false });
            const scale = item.humanoidRig.getBone('LeftArm').scale.toArray();
            const stored = { ...item.proportions };
            window.Poser3DProportions.reset(item, { force: true, markDirty: false });
            return { scale, stored };
        }""")
        assert sorted(legacy_thickness["scale"])[1] > 1.2, legacy_thickness
        close_enough(legacy_thickness["stored"]["upperArmThickness"], 1.4, 0.0001, "legacy limb thickness fallback", legacy_thickness)

        shoulder_isolated = page.evaluate("""() => {
            const item = window.__propItem;
            window.Poser3DProportions.reset(item, { force: true, markDirty: false });
            const before = window.__propMeasure();
            window.Poser3DProportions.apply(item, { shoulderWidth: 1.15 }, { force: true, markDirty: false });
            const after = window.__propMeasure();
            return { before, after, ratio: after.shoulders / before.shoulders };
        }""")
        close_enough(shoulder_isolated["ratio"], 1.15, 0.04, "isolated shoulder width", shoulder_isolated)

        preservation = page.evaluate("""() => {
            const item = window.__propItem;
            const rig = item.humanoidRig;
            const arm = rig.getBone('LeftArm');
            const forearm = rig.getBone('LeftForeArm');
            const hips = rig.getBone('Hips');
            arm.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.23)).normalize();
            hips.position.x += 0.031;
            const restForearm = rig.restPoseByUuid[forearm.uuid].localPosition.clone();
            forearm.position.copy(restForearm).add(new THREE.Vector3(0.017, 0, 0));
            item.root.updateMatrixWorld(true);
            const before = {
                armQuaternion: arm.quaternion.toArray(),
                hipsPosition: hips.position.toArray(),
                forearmPosition: forearm.position.toArray()
            };
            window.Poser3DProportions.apply(item, { headSize: 1.25, torsoLength: 1.1 }, { force: true, markDirty: false });
            const after = {
                armQuaternion: arm.quaternion.toArray(),
                hipsPosition: hips.position.toArray(),
                forearmPosition: forearm.position.toArray(),
                restForearm: restForearm.toArray()
            };
            forearm.position.copy(restForearm);
            item.root.updateMatrixWorld(true);
            return { before, after };
        }""")
        quaternion_delta = max(abs(a - b) for a, b in zip(preservation["before"]["armQuaternion"], preservation["after"]["armQuaternion"]))
        hips_delta = max(abs(a - b) for a, b in zip(preservation["before"]["hipsPosition"], preservation["after"]["hipsPosition"]))
        manual_offset = preservation["after"]["forearmPosition"][0] - preservation["after"]["restForearm"][0]
        assert quaternion_delta < 1e-8, preservation
        assert hips_delta < 1e-8, preservation
        close_enough(manual_offset, 0.017, 1e-6, "manual bone translation preservation", preservation)

        reset_state = page.evaluate("""() => {
            window.Poser3DProportions.reset(window.__propItem, { force: true, markDirty: false });
            return window.__propMeasure();
        }""")
        close_enough(reset_state["upperArm"] / rest["upperArm"], 1.0, 0.025, "upper arm reset", reset_state)
        close_enough(reset_state["thigh"] / rest["thigh"], 1.0, 0.025, "leg reset", reset_state)
        close_enough(reset_state["torso"] / rest["torso"], 1.0, 0.025, "torso reset", reset_state)
        close_enough(reset_state["rootScale"] / rest["rootScale"], 1.0, 0.001, "root scale reset", reset_state)

        reset_persistence = page.evaluate("""() => {
            const item = window.__propItem;
            window.Poser3DProportions.apply(item, { armLength: 1.3 }, { force: true, markDirty: false });
            const before = window.__propMeasure();
            window.SkeletonRig.resetAll();
            const after = window.__propMeasure();
            window.Poser3DProportions.reset(item, { force: true, markDirty: false });
            return { before, after, reset: window.__propMeasure() };
        }""")
        close_enough(reset_persistence["before"]["upperArm"] / rest["upperArm"], 1.3, 0.035, "pre-reset arm", reset_persistence)
        close_enough(reset_persistence["after"]["upperArm"] / rest["upperArm"], 1.3, 0.035, "post-reset arm persistence", reset_persistence)
        close_enough(reset_persistence["reset"]["upperArm"] / rest["upperArm"], 1.0, 0.025, "final arm reset", reset_persistence)

        selective_reset_setup = page.evaluate("""() => {
            const item = window.__propItem;
            const rig = item.humanoidRig;
            setActiveItem(item);
            window.SkeletonRig.show();
            window.SkeletonRig.resetAll();
            window.Poser3DProportions.reset(item, { force: true, markDirty: false, preserveManualPositions: false });
            window.Poser3DProportions.apply(item, { armLength: 1.3, legLength: 1.2 }, { force: true, markDirty: false });
            rig.getBone('LeftArm').position.x += 0.017;
            rig.getBone('LeftLeg').position.x += 0.013;
            item.root.updateMatrixWorld(true);
            const upperArm = rig.getBone('LeftArm').getWorldPosition(new THREE.Vector3());
            const forearm = rig.getBone('LeftForeArm').getWorldPosition(new THREE.Vector3());
            const world = upperArm.lerp(forearm, 0.35);
            const projected = world.project(camera);
            const rect = renderer.domElement.getBoundingClientRect();
            return {
                x: rect.left + (projected.x + 1) * 0.5 * rect.width,
                y: rect.top + (1 - projected.y) * 0.5 * rect.height
            };
        }""")
        page.mouse.click(selective_reset_setup["x"], selective_reset_setup["y"])
        page.wait_for_timeout(100)
        assert page.evaluate("() => window.SkeletonRig.getSelectedBoneName()") == "upperarm_l"
        selective_before = page.evaluate("""() => {
            const item = window.__propItem;
            const rig = item.humanoidRig;
            const offset = (slot) => {
                const base = item.proportionPositionBase[slot];
                const position = rig.getBone(slot).position;
                return [position.x - base[0], position.y - base[1], position.z - base[2]];
            };
            return { arm: offset('LeftArm'), leg: offset('LeftLeg'), rootY: item.root.position.y };
        }""")
        close_enough(selective_before["arm"][0], 0.017, 0.0002, "selected bone manual translation before reset", selective_before)
        close_enough(selective_before["leg"][0], 0.013, 0.0002, "other bone manual translation before reset", selective_before)
        page.click("#bcp-reset-btn", force=True)
        page.wait_for_timeout(100)
        selective_after = page.evaluate("""() => {
            const item = window.__propItem;
            const rig = item.humanoidRig;
            const offset = (slot) => {
                const base = item.proportionPositionBase[slot];
                const position = rig.getBone(slot).position;
                return [position.x - base[0], position.y - base[1], position.z - base[2]];
            };
            const result = { arm: offset('LeftArm'), leg: offset('LeftLeg'), rootY: item.root.position.y };
            window.SkeletonRig.resetAll();
            window.Poser3DProportions.reset(item, { force: true, markDirty: false, preserveManualPositions: false });
            return result;
        }""")
        close_enough(selective_after["arm"][0], 0.0, 0.0002, "selected bone manual translation reset", selective_after)
        close_enough(selective_after["leg"][0], 0.013, 0.0002, "other bone manual translation survives selected reset", selective_after)
        close_enough(selective_after["rootY"], selective_before["rootY"], 0.000001, "unrelated selected reset preserves object root height", selective_after)

        height_child = page.evaluate("""() => {
            const item = window.__propItem;
            const base = window.__propMeasure();
            window.Poser3DProportions.apply(item, { height: 1.2 }, { force: true, markDirty: false });
            const taller = window.__propMeasure();
            window.Poser3DProportions.apply(item, { height: 1, adultChild: 1 }, { force: true, markDirty: false });
            const child = window.__propMeasure();
            const effective = window.Poser3DProportions.effective(item.proportions);
            window.Poser3DProportions.reset(item, { force: true, markDirty: false });
            const reset = window.__propMeasure();
            setCharacterUniformScale(item, 1.1);
            const uniformBase = window.__propMeasure();
            window.Poser3DProportions.apply(item, { height: 1.2 }, { force: true, markDirty: false });
            const uniformTaller = window.__propMeasure();
            window.Poser3DProportions.reset(item, { force: true, markDirty: false });
            const uniformReset = window.__propMeasure();
            setCharacterUniformScale(item, 1);
            return { base, taller, child, effective, reset, uniformBase, uniformTaller, uniformReset, uniformFinal: window.__propMeasure() };
        }""")
        close_enough(height_child["taller"]["rootScale"] / height_child["base"]["rootScale"], 1.2, 0.001, "height root scale", height_child)
        close_enough(height_child["child"]["rootScale"] / height_child["base"]["rootScale"], 0.72, 0.002, "adult-child height", height_child)
        close_enough(height_child["child"]["upperArm"] / height_child["base"]["upperArm"], 0.88, 0.035, "adult-child arm ratio", height_child)
        close_enough(height_child["child"]["thigh"] / height_child["base"]["thigh"], 0.78, 0.035, "adult-child leg ratio", height_child)
        close_enough(height_child["effective"]["headSize"], 1.46, 0.001, "adult-child effective head", height_child)
        close_enough(height_child["reset"]["rootScale"] / height_child["base"]["rootScale"], 1.0, 0.001, "height reset", height_child)
        close_enough(height_child["uniformBase"]["rootScale"] / height_child["base"]["rootScale"], 1.1, 0.001, "uniform scale base", height_child)
        close_enough(height_child["uniformTaller"]["rootScale"] / height_child["uniformBase"]["rootScale"], 1.2, 0.001, "height composes uniform scale", height_child)
        close_enough(height_child["uniformReset"]["rootScale"] / height_child["uniformBase"]["rootScale"], 1.0, 0.001, "height reset preserves uniform scale", height_child)
        close_enough(height_child["uniformFinal"]["rootScale"] / height_child["base"]["rootScale"], 1.0, 0.001, "uniform scale restoration", height_child)

        spatial = page.evaluate("""() => {
            const item = window.__propItem;
            window.Poser3DProportions.reset(item, { force: true, markDirty: false });
            item.root.updateMatrixWorld(true);
            const before = window.__propSpatialWidth();
            window.Poser3DProportions.apply(item, { shoulderWidth: 1.3 }, { force: true, markDirty: false });
            item.root.updateMatrixWorld(true);
            const after = window.__propSpatialWidth();
            window.Poser3DProportions.reset(item, { force: true, markDirty: false });
            return { before, after, ratio: after / before };
        }""")
        assert spatial["ratio"] > 1.08, spatial

        serialization = page.evaluate("""() => {
            const item = window.__propItem;
            window.Poser3DProportions.apply(item, { height: 1.15, armLength: 1.3 }, { force: true, markDirty: false });
            item.root.updateMatrixWorld(true);
            const custom = window.__propMeasure();
            const scene = JSON.parse(JSON.stringify(window.Poser3DSceneMetadata.build('proportions-restore')));
            const object = scene.objects.find((entry) => entry.object_id === String(item.id));
            window.Poser3DProportions.reset(item, { force: true, markDirty: false });
            const reset = window.__propMeasure();
            restoreSceneState(scene);
            const restored = window.__propMeasure();
            return { custom, reset, restored, serialized: object?.proportions, serializedScale: object?.scale };
        }""")
        assert serialization["serialized"], serialization
        close_enough(serialization["serialized"]["height"], 1.15, 0.0001, "serialized height", serialization)
        close_enough(serialization["serialized"]["armLength"], 1.3, 0.0001, "serialized arm", serialization)
        close_enough(serialization["restored"]["rootScale"] / serialization["custom"]["rootScale"], 1.0, 0.002, "restore root scale", serialization)
        close_enough(serialization["restored"]["upperArm"] / serialization["custom"]["upperArm"], 1.0, 0.025, "restore arm length", serialization)
        close_enough(serialization["restored"]["proportions"]["height"], 1.15, 0.0001, "restore state height", serialization)

        legacy_scene = page.evaluate("""() => {
            const item = window.__propItem;
            window.Poser3DProportions.reset(item, { force: true, markDirty: false });
            const bone = item.humanoidRig.getBone('LeftForeArm');
            const originalScale = bone.scale.clone();
            const originalPosition = bone.position.clone();
            bone.scale.set(1.11, 1.07, 1.13);
            bone.position.x += 0.011;
            item.root.updateMatrixWorld(true);
            const scene = JSON.parse(JSON.stringify(window.Poser3DSceneMetadata.build('legacy-no-proportions')));
            const object = scene.objects.find((entry) => entry.object_id === String(item.id));
            delete object.proportions;
            const expectedScale = bone.scale.toArray();
            const expectedX = bone.position.x;
            bone.scale.copy(originalScale);
            bone.position.copy(originalPosition);
            item.root.updateMatrixWorld(true);
            restoreSceneState(scene);
            return {
                expectedScale,
                expectedX,
                scale: bone.scale.toArray(),
                positionX: bone.position.x,
                proportions: item.proportions,
                positionBase: item.proportionPositionBase
            };
        }""")
        assert legacy_scene["proportions"] is None, legacy_scene
        assert legacy_scene["positionBase"] is None, legacy_scene
        for actual, expected in zip(legacy_scene["scale"], legacy_scene["expectedScale"]):
            close_enough(actual, expected, 0.0002, "legacy manual bone scale", legacy_scene)
        close_enough(legacy_scene["positionX"], legacy_scene["expectedX"], 0.0002, "legacy manual bone position", legacy_scene)

        page.evaluate("""() => {
            window.Poser3DProportions.reset(window.__propItem, { force: true, markDirty: false, preserveManualPositions: false });
            window.Poser3DProportions.refresh(window.__propItem);
            window.Poser3DHistory.reset();
        }""")
        slider = page.locator('input[data-proportion-name="armLength"]')
        assert slider.count() == 1
        slider.evaluate("""(input) => {
            input.value = '1.3';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
        }""")
        page.wait_for_function("window.Poser3DHistory.canUndo()", timeout=3000)
        page.evaluate("window.Poser3DHistory.undo()")
        page.wait_for_function("Math.abs((window.__propMeasure().upperArm / %s) - 1) < 0.04" % rest["upperArm"], timeout=5000)
        page.evaluate("window.Poser3DHistory.redo()")
        page.wait_for_function("Math.abs((window.__propMeasure().upperArm / %s) - 1.3) < 0.05" % rest["upperArm"], timeout=5000)

        compact_layout = page.evaluate("""() => {
            const input = document.querySelector('input[data-proportion-name="armLength"]');
            const section = document.getElementById('proportion-section');
            const panel = document.getElementById('scene-panel');
            return {
                rows: document.querySelectorAll('.proportion-row').length,
                sectionOverflow: section.scrollWidth - section.clientWidth,
                panelOverflow: panel.scrollWidth - panel.clientWidth,
                rowOverflow: input.parentElement.scrollWidth - input.parentElement.clientWidth
            };
        }""")
        assert compact_layout["rows"] == 12, compact_layout
        assert compact_layout["sectionOverflow"] <= 1, compact_layout
        assert compact_layout["panelOverflow"] <= 1, compact_layout
        assert compact_layout["rowOverflow"] <= 1, compact_layout

        page.click("#object-lock-toggle")
        locked = page.evaluate("""() => ({
            sliderDisabled: [...document.querySelectorAll('.proportion-row input[type=range]')].every((input) => input.disabled),
            resetDisabled: document.getElementById('btn-reset-proportions')?.disabled,
            programmatic: window.Poser3DProportions.apply(window.__propItem, { armLength: 0.8 }, { markDirty: false })
        })""")
        assert locked == {"sliderDisabled": True, "resetDisabled": True, "programmatic": False}, locked
        page.click("#object-lock-toggle")

        browser.close()

    assert errors == [], errors
    print("PASS: proportions panel, non-destructive scaling, reset persistence, serialization, undo/redo, locking, compact layout, and spatial skinning")


if __name__ == "__main__":
    main()
