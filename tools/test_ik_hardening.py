#!/usr/bin/env python3
"""Browser integration regression for hardened analytic IK."""
import argparse
import json
import sys

from playwright.sync_api import sync_playwright


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    result = {"console_errors": []}
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1100, "height": 800})
        page.on(
            "console",
            lambda msg: result["console_errors"].append(msg.text)
            if msg.type == "error"
            and "cloud.comfy.org" not in msg.text
            and "api.comfy.org" not in msg.text
            and "Sentry" not in msg.text
            else None,
        )
        page.on("pageerror", lambda e: result["console_errors"].append(str(e)))
        page.goto(args.base_url + "/poser3d_ui/index.html?ik-hardening=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close")
        page.wait_for_function(
            "window.SkeletonRig && window.SkeletonRig.getPoseMetadata().bones.length > 40 && window.Poser3DIKHardening",
            timeout=30000,
        )

        result["scaled_exactness"] = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            const rig = item.humanoidRig;
            const upper = rig.getBone('LeftArm');
            const end = rig.getBone('LeftHand');
            window.SkeletonRig.resetAll();
            upper.scale.set(1.5, 0.65, 1.15);
            item.root.updateMatrixWorld(true);
            const rootPos = upper.getWorldPosition(new THREE.Vector3());
            const target = rootPos.clone().add(new THREE.Vector3(0.22, -0.05, 0.16));
            const solved = window.SkeletonRig.solveIKTarget('lefthand', target.toArray());
            item.root.updateMatrixWorld(true);
            const error = end.getWorldPosition(new THREE.Vector3()).distanceTo(target);
            upper.scale.set(1, 1, 1);
            window.SkeletonRig.resetAll();
            item.root.updateMatrixWorld(true);
            return { solved, error };
        }""")
        assert result["scaled_exactness"]["solved"]["ok"] is True, result["scaled_exactness"]
        assert result["scaled_exactness"]["solved"]["canonical"] is True, result["scaled_exactness"]
        assert result["scaled_exactness"]["error"] < 0.001, result["scaled_exactness"]

        result["forearm_twist_preserved"] = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            const rig = item.humanoidRig;
            const adapter = rig.adapter;
            const upper = rig.getBone('LeftArm');
            const mid = rig.getBone('LeftForeArm');
            const end = rig.getBone('LeftHand');
            function basisQuaternion(xAxis, yAxis) {
                const x = xAxis.clone().normalize();
                const y = yAxis.clone().normalize();
                const z = new THREE.Vector3().crossVectors(x, y).normalize();
                x.crossVectors(y, z).normalize();
                return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)).normalize();
            }
            function hingedOrientation(direction, hinge) {
                const frame = rig.frames.LeftForeArm;
                const out = basisQuaternion(hinge, direction);
                const from = new THREE.Vector3(frame.hingeAxisCanonical.x, 0, frame.hingeAxisCanonical.z).normalize();
                out.multiply(new THREE.Quaternion().setFromUnitVectors(from, new THREE.Vector3(1, 0, 0))).normalize();
                return out;
            }
            function rollDeg(neutral, actual) {
                const relative = neutral.clone().invert().multiply(actual).normalize();
                if (relative.w < 0) relative.set(-relative.x, -relative.y, -relative.z, -relative.w);
                return Math.atan2(
                    2 * (relative.w * relative.y + relative.x * relative.z),
                    1 - 2 * (relative.y * relative.y + relative.x * relative.x)
                ) * 180 / Math.PI;
            }
            function measureTwist() {
                item.root.updateMatrixWorld(true);
                const root = upper.getWorldPosition(new THREE.Vector3());
                const middle = mid.getWorldPosition(new THREE.Vector3());
                const endPos = end.getWorldPosition(new THREE.Vector3());
                const axis = endPos.clone().sub(root).normalize();
                const lowerDirection = endPos.clone().sub(middle).normalize();
                const pole = window.Poser3DIKHardening.currentPoleDirection(root, middle, endPos);
                const hinge = new THREE.Vector3().crossVectors(pole, axis).normalize();
                return rollDeg(
                    hingedOrientation(lowerDirection, hinge),
                    adapter.getCanonicalWorldQuaternion('LeftForeArm', mid, new THREE.Quaternion())
                );
            }
            window.SkeletonRig.resetAll();
            item.root.updateMatrixWorld(true);
            const base = adapter.getCanonicalWorldQuaternion('LeftForeArm', mid, new THREE.Quaternion());
            adapter.setBoneFromCanonicalWorldQuaternion(
                'LeftForeArm',
                mid,
                base.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(35)))
            );
            item.root.updateMatrixWorld(true);
            const before = measureTwist();
            const target = end.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0.025, 0.01, 0.005));
            const solved = window.SkeletonRig.solveDynamicIK(end, target, 3, 12);
            item.root.updateMatrixWorld(true);
            const after = measureTwist();
            const error = end.getWorldPosition(new THREE.Vector3()).distanceTo(target);
            window.SkeletonRig.resetAll();
            return { before, after, error, canonical: solved.canonical };
        }""")
        assert result["forearm_twist_preserved"]["before"] > 34.0, result["forearm_twist_preserved"]
        assert abs(result["forearm_twist_preserved"]["after"] - result["forearm_twist_preserved"]["before"]) < 0.25, result["forearm_twist_preserved"]
        assert result["forearm_twist_preserved"]["error"] < 0.001, result["forearm_twist_preserved"]
        assert result["forearm_twist_preserved"]["canonical"] is True, result["forearm_twist_preserved"]

        result["pole_continuity"] = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            const rig = item.humanoidRig;
            window.SkeletonRig.resetAll();
            const upper = rig.getBone('LeftArm');
            const mid = rig.getBone('LeftForeArm');
            const end = rig.getBone('LeftHand');
            const root0 = upper.getWorldPosition(new THREE.Vector3());
            const axis = new THREE.Vector3(0.45, -0.85, 0.2).normalize();
            const lateral = new THREE.Vector3(0, 0, 1).addScaledVector(axis, -axis.z).normalize();
            const reach = root0.distanceTo(mid.getWorldPosition(new THREE.Vector3()))
                + mid.getWorldPosition(new THREE.Vector3()).distanceTo(end.getWorldPosition(new THREE.Vector3()))
                - 0.002;
            const stabilizer = window.Poser3DIKHardening.createPolePlaneStabilizer();
            const rows = [];
            for (let index = -12; index <= 12; index += 1) {
                const target = root0.clone().addScaledVector(axis, reach).addScaledVector(lateral, index * 0.004);
                const solved = window.SkeletonRig.solveDynamicIK(end, target, 3, 12, { poleStabilizer: stabilizer });
                item.root.updateMatrixWorld(true);
                const root = upper.getWorldPosition(new THREE.Vector3());
                const pole = window.Poser3DIKHardening.currentPoleDirection(
                    root,
                    mid.getWorldPosition(new THREE.Vector3()),
                    end.getWorldPosition(new THREE.Vector3())
                );
                const row = { pole: pole.toArray(), error: solved.error };
                if (rows.length) {
                    row.stepDot = pole.dot(new THREE.Vector3().fromArray(rows[rows.length - 1].pole));
                    row.firstDot = pole.dot(new THREE.Vector3().fromArray(rows[0].pole));
                } else {
                    row.stepDot = 1;
                    row.firstDot = 1;
                }
                rows.push(row);
            }
            window.SkeletonRig.resetAll();
            return {
                minStepDot: Math.min(...rows.map((row) => row.stepDot)),
                minFirstDot: Math.min(...rows.map((row) => row.firstDot)),
                maxError: Math.max(...rows.map((row) => row.error)),
                rows
            };
        }""")
        assert result["pole_continuity"]["minStepDot"] > 0.995, result["pole_continuity"]
        assert result["pole_continuity"]["minFirstDot"] > 0.85, result["pole_continuity"]
        assert result["pole_continuity"]["maxError"] < 0.001, result["pole_continuity"]

        result["reach_matrix_24"] = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            const rig = item.humanoidRig;
            const specs = [
                { key: 'lefthand', upper: 'LeftArm', mid: 'LeftForeArm', end: 'LeftHand' },
                { key: 'righthand', upper: 'RightArm', mid: 'RightForeArm', end: 'RightHand' },
                { key: 'leftfoot', upper: 'LeftUpLeg', mid: 'LeftLeg', end: 'LeftFoot' },
                { key: 'rightfoot', upper: 'RightUpLeg', mid: 'RightLeg', end: 'RightFoot' }
            ];
            const directions = [
                ['+X', new THREE.Vector3(1, 0, 0)],
                ['-X', new THREE.Vector3(-1, 0, 0)],
                ['+Y', new THREE.Vector3(0, 1, 0)],
                ['-Y', new THREE.Vector3(0, -1, 0)],
                ['+Z', new THREE.Vector3(0, 0, 1)],
                ['-Z', new THREE.Vector3(0, 0, -1)]
            ];
            const cases = [];
            specs.forEach((spec) => {
                directions.forEach(([label, direction]) => {
                    window.SkeletonRig.resetAll();
                    item.root.updateMatrixWorld(true);
                    const upper = rig.getBone(spec.upper);
                    const mid = rig.getBone(spec.mid);
                    const end = rig.getBone(spec.end);
                    const rootPos = upper.getWorldPosition(new THREE.Vector3());
                    const midPos = mid.getWorldPosition(new THREE.Vector3());
                    const endPos = end.getWorldPosition(new THREE.Vector3());
                    const upperLength = rootPos.distanceTo(midPos);
                    const lowerLength = midPos.distanceTo(endPos);
                    const target = rootPos.clone().addScaledVector(direction, (upperLength + lowerLength) * 0.62);
                    const solved = window.SkeletonRig.solveIKTarget(spec.key, target.toArray());
                    item.root.updateMatrixWorld(true);
                    const solvedEnd = end.getWorldPosition(new THREE.Vector3());
                    cases.push({
                        limb: spec.key,
                        direction: label,
                        ok: solved.ok,
                        method: solved.method,
                        error: solvedEnd.distanceTo(target),
                        upperLengthDelta: Math.abs(rootPos.distanceTo(mid.getWorldPosition(new THREE.Vector3())) - upperLength),
                        lowerLengthDelta: Math.abs(mid.getWorldPosition(new THREE.Vector3()).distanceTo(solvedEnd) - lowerLength)
                    });
                });
            });
            window.SkeletonRig.resetAll();
            return {
                count: cases.length,
                failures: cases.filter((row) => !row.ok || row.method !== 'analytic' || row.error >= 0.006 || row.upperLengthDelta >= 0.001 || row.lowerLengthDelta >= 0.001),
                maxError: Math.max(...cases.map((row) => row.error)),
                cases
            };
        }""")
        assert result["reach_matrix_24"]["count"] == 24, result["reach_matrix_24"]
        assert result["reach_matrix_24"]["failures"] == [], result["reach_matrix_24"]
        assert result["reach_matrix_24"]["maxError"] < 0.006, result["reach_matrix_24"]

        result["hold_300"] = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            const rig = item.humanoidRig;
            window.SkeletonRig.resetAll();
            const upper = rig.getBone('LeftArm');
            const mid = rig.getBone('LeftForeArm');
            const end = rig.getBone('LeftHand');
            const rootPos = upper.getWorldPosition(new THREE.Vector3());
            const target = rootPos.clone().add(new THREE.Vector3(0.22, -0.05, 0.16));
            const stabilizer = window.Poser3DIKHardening.createPolePlaneStabilizer();
            const solve = () => window.SkeletonRig.solveDynamicIK(end, target, 3, 12, { poleStabilizer: stabilizer });
            solve();
            item.root.updateMatrixWorld(true);
            const capture = () => [upper, mid, end].map((bone) => ({
                q: bone.quaternion.toArray(),
                w: bone.getWorldPosition(new THREE.Vector3()).toArray()
            }));
            const initial = capture();
            for (let iteration = 0; iteration < 300; iteration += 1) solve();
            item.root.updateMatrixWorld(true);
            const final = capture();
            let maxQuaternionDelta = 0;
            let maxPositionDrift = 0;
            initial.forEach((before, index) => {
                const after = final[index];
                maxQuaternionDelta = Math.max(maxQuaternionDelta, ...before.q.map((value, component) => Math.abs(value - after.q[component])));
                maxPositionDrift = Math.max(maxPositionDrift, new THREE.Vector3().fromArray(before.w).distanceTo(new THREE.Vector3().fromArray(after.w)));
            });
            window.SkeletonRig.resetAll();
            return { maxQuaternionDelta, maxPositionDrift };
        }""")
        assert result["hold_300"]["maxQuaternionDelta"] < 1e-12, result["hold_300"]
        assert result["hold_300"]["maxPositionDrift"] < 1e-12, result["hold_300"]

        result["pinned_orientation"] = page.evaluate("""async () => {
            const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
            const item = builtInCharacters()[0];
            window.SkeletonRig.resetAll();
            window.Poser3DConstraints.clear({ silent: true });
            let foot = null;
            item.root.traverse((child) => { if (child.isBone && /^foot_l$/i.test(child.name)) foot = child; });
            item.root.updateMatrixWorld(true);
            const startPos = foot.getWorldPosition(new THREE.Vector3());
            const startQuat = window.Poser3DHumanoidRig.extractWorldRotationQuat(foot, new THREE.Quaternion());
            const pinned = window.Poser3DConstraints.pinContact('left_foot', startPos.toArray(), { objectId: String(item.id) });
            window.SkeletonRig.applyBuiltinPose('Walking');
            await sleep(240);
            item.root.updateMatrixWorld(true);
            const endQuat = window.Poser3DHumanoidRig.extractWorldRotationQuat(foot, new THREE.Quaternion());
            const dot = startQuat.x * endQuat.x + startQuat.y * endQuat.y + startQuat.z * endQuat.z + startQuat.w * endQuat.w;
            const output = {
                pinned,
                positionError: foot.getWorldPosition(new THREE.Vector3()).distanceTo(startPos),
                orientationDeg: 2 * Math.acos(Math.min(1, Math.abs(dot))) * 180 / Math.PI,
                diagnostics: window.Poser3DConstraints.diagnostics()
            };
            window.Poser3DConstraints.clear({ silent: true });
            window.SkeletonRig.resetAll();
            return output;
        }""")
        assert result["pinned_orientation"]["pinned"]["ok"] is True, result["pinned_orientation"]
        assert result["pinned_orientation"]["positionError"] < 0.005, result["pinned_orientation"]
        assert result["pinned_orientation"]["orientationDeg"] < 0.5, result["pinned_orientation"]

        browser.close()
    print(json.dumps(result, indent=2))
    assert not result["console_errors"], result["console_errors"]
    return 0


if __name__ == "__main__":
    sys.exit(main())
