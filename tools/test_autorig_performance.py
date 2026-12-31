import argparse

from playwright.sync_api import sync_playwright


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")
    errors = []

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 900, "height": 700})
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base_url + "/poser3d_ui/index.html?autorig-performance=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("Boolean(window.Poser3DAutoRigWeights)", timeout=15000)

        result = page.evaluate("""async () => {
            const count = 100000;
            const positions = new Float32Array(count * 3);
            const indices = new Uint32Array(count);
            for (let i = 0; i < count; i += 1) {
                const ring = i % 500;
                const layer = Math.floor(i / 500);
                const angle = ring / 500 * Math.PI * 2;
                const radius = 0.16 + ((i * 17) % 23) * 0.001;
                positions[i * 3] = Math.cos(angle) * radius;
                positions[i * 3 + 1] = layer / 199 * 1.7;
                positions[i * 3 + 2] = Math.sin(angle) * radius;
                indices[i] = i;
            }
            const joints = {
                Hips: { position: [0, 0.8, 0] }, Spine: { position: [0, 1, 0] },
                Spine1: { position: [0, 1.15, 0] }, Spine2: { position: [0, 1.3, 0] },
                Neck: { position: [0, 1.45, 0] }, Head: { position: [0, 1.6, 0] },
                LeftShoulder: { position: [-0.12, 1.38, 0] }, LeftArm: { position: [-0.2, 1.34, 0] },
                LeftForeArm: { position: [-0.4, 1.05, 0] }, LeftHand: { position: [-0.55, 0.75, 0] },
                RightShoulder: { position: [0.12, 1.38, 0] }, RightArm: { position: [0.2, 1.34, 0] },
                RightForeArm: { position: [0.4, 1.05, 0] }, RightHand: { position: [0.55, 0.75, 0] },
                LeftUpLeg: { position: [-0.09, 0.75, 0] }, LeftLeg: { position: [-0.1, 0.43, 0] },
                LeftFoot: { position: [-0.1, 0.08, 0.02] }, LeftToeBase: { position: [-0.1, 0.025, 0.12] },
                RightUpLeg: { position: [0.09, 0.75, 0] }, RightLeg: { position: [0.1, 0.43, 0] },
                RightFoot: { position: [0.1, 0.08, 0.02] }, RightToeBase: { position: [0.1, 0.025, 0.12] }
            };
            const slots = window.Poser3DAutoRigSkeleton.slots();
            const parent = window.Poser3DAutoRigSkeleton.parent();
            const segments = window.Poser3DAutoRigWeights.buildSegments(joints, parent, 1.7, slots);
            let ticks = 0;
            const timer = setInterval(() => { ticks += 1; }, 10);
            const start = performance.now();
            const task = window.Poser3DAutoRigWeights.generateWithWorker({
                jobId: "autorig-100k-benchmark",
                boneCount: slots.length,
                bodyHeight: 1.7,
                segments,
                meshes: [{ key: "benchmark", positions, indices }]
            });
            const meshes = await task.promise;
            clearInterval(timer);
            const elapsedMs = performance.now() - start;

            const cancelPositions = new Float32Array(3000 * 3);
            const cancelIndices = new Uint32Array(3000);
            for (let i = 0; i < 3000; i += 1) cancelIndices[i] = i;
            const cancelTask = window.Poser3DAutoRigWeights.generateWithWorker({
                jobId: "autorig-cancel",
                boneCount: slots.length,
                bodyHeight: 1.7,
                segments,
                meshes: [{ key: "cancel", positions: cancelPositions, indices: cancelIndices }]
            });
            cancelTask.cancel();
            let cancelError = null;
            try { await cancelTask.promise; } catch (error) { cancelError = error.message; }
            return {
                elapsedMs,
                ticks,
                vertexCount: meshes[0].vertexCount,
                weightRows: meshes[0].skinWeights.length / 4,
                cancelError,
                cancelled: cancelTask.cancelled
            };
        }""")
        browser.close()

    assert result["vertexCount"] == 100000, result
    assert result["weightRows"] == 100000, result
    assert result["elapsedMs"] < 3000, result
    assert result["ticks"] >= 2, result
    assert result["cancelled"] is True, result
    assert "cancel" in result["cancelError"].lower(), result
    assert not errors, errors


if __name__ == "__main__":
    main()
