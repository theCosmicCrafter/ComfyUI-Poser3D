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
        page.goto(base_url + "/poser3d_ui/index.html?anim-scrubber=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)

        # Initially hidden because built-in mannequins have no animation clips
        initially_hidden = page.evaluate("() => document.getElementById('anim-scrubber-section')?.hidden === true")
        assert initially_hidden, "Expected scrubber to be hidden when active item has no clips"

        # Attach a real AnimationClip rotating upperarm_l
        setup = page.evaluate(r"""() => {
            const item = builtInCharacters()[0];
            let armBone = null;
            item.root.traverse((obj) => {
                if (!armBone && obj.isBone && /upperarm[_.]l|leftarm|leftshoulder/i.test(obj.name)) armBone = obj;
            });
            if (!armBone) return { ok: false, reason: 'arm-bone-not-found' };
            const q0 = armBone.quaternion.clone();
            const q1 = q0.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.9));
            const track = new THREE.QuaternionKeyframeTrack(
                armBone.name + '.quaternion',
                [0, 1],
                [q0.x, q0.y, q0.z, q0.w, q1.x, q1.y, q1.z, q1.w]
            );
            const clip = new THREE.AnimationClip('WaveClip', 1.0, [track]);
            item.animationClips = [clip];
            window.Poser3DAnimation.refreshUI();
            window.Poser3DHistory?.reset?.();
            return {
                ok: true,
                boneName: armBone.name,
                initialQuat: armBone.quaternion.toArray(),
                hiddenAfterAttach: document.getElementById('anim-scrubber-section')?.hidden,
                clips: window.Poser3DAnimation.getClips()
            };
        }""")
        assert setup["ok"], setup
        assert setup["hiddenAfterAttach"] is False, setup
        assert len(setup["clips"]) == 1 and setup["clips"][0]["name"] == "WaveClip", setup

        # Seek to t=0.5s
        seek_res = page.evaluate("""() => {
            const res = window.Poser3DAnimation.seek(0.5);
            const item = builtInCharacters()[0];
            let armBone = null;
            item.root.traverse((obj) => { if (obj.isBone && obj.name === '""" + setup["boneName"] + """') armBone = obj; });
            return {
                res,
                quat: armBone.quaternion.toArray(),
                poseLabel: item.poseLabel,
                state: window.Poser3DAnimation.getState()
            };
        }""")
        assert seek_res["res"]["ok"] is True, seek_res
        assert abs(seek_res["state"]["time"] - 0.5) < 1e-3, seek_res
        assert "WaveClip" in seek_res["poseLabel"], seek_res
        assert any(abs(a - b) > 1e-2 for a, b in zip(seek_res["quat"], setup["initialQuat"])), seek_res

        # Undo restores initial bone quaternion after seek
        page.wait_for_timeout(100)
        page.keyboard.press("Control+z")
        page.wait_for_timeout(250)
        undone = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            let armBone = null;
            item.root.traverse((obj) => { if (obj.isBone && obj.name === '""" + setup["boneName"] + """') armBone = obj; });
            return {
                quat: armBone.quaternion.toArray(),
                canUndo: window.Poser3DHistory.canUndo(),
                canRedo: window.Poser3DHistory.canRedo(),
                debug: window.Poser3DHistory.debugInfo(),
                activeElement: document.activeElement?.tagName || null,
                activeId: document.activeElement?.id || null
            };
        }""")
        assert all(abs(a - b) < 1e-3 for a, b in zip(undone["quat"], setup["initialQuat"])), undone
        undone_time = page.evaluate("() => window.Poser3DAnimation.getState().time")
        assert undone_time < 0.001, {"undone_time": undone_time, "undone": undone}

        # Redo restores both the bone quaternion and exact animation clock state.
        page.keyboard.press("Control+y")
        page.wait_for_timeout(250)
        redone = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            let armBone = null;
            item.root.traverse((obj) => { if (obj.isBone && obj.name === '""" + setup["boneName"] + """') armBone = obj; });
            return {
                quat: armBone.quaternion.toArray(),
                state: window.Poser3DAnimation.getState(),
                debug: window.Poser3DHistory.debugInfo()
            };
        }""")
        assert abs(redone["state"]["time"] - 0.5) < 0.001, redone
        assert all(abs(a - b) < 1e-3 for a, b in zip(redone["quat"], seek_res["quat"])), redone

        # Play continuously advances the render loop, then pause stops it
        play_res = page.evaluate("() => window.Poser3DAnimation.play()")
        assert play_res["ok"] is True and play_res["playing"] is True, play_res
        play_start = page.evaluate("() => window.Poser3DAnimation.getState().time")
        page.wait_for_timeout(160)
        play_later = page.evaluate("() => window.Poser3DAnimation.getState().time")
        assert play_later != play_start, {"play_start": play_start, "play_later": play_later}
        pause_res = page.evaluate("() => window.Poser3DAnimation.pause()")
        assert pause_res["ok"] is True and pause_res["playing"] is False, pause_res

        # Lock rejection
        lock_res = page.evaluate("""() => {
            const item = builtInCharacters()[0];
            setObjectLocked(item, true);
            const blockedSeek = window.Poser3DAnimation.seek(0.2);
            const blockedPlay = window.Poser3DAnimation.play();
            setObjectLocked(item, false);
            return { blockedSeek, blockedPlay };
        }""")
        assert lock_res["blockedSeek"] == {"ok": False, "reason": "object-locked"}, lock_res
        assert lock_res["blockedPlay"] == {"ok": False, "reason": "object-locked"}, lock_res

        assert not errors, f"Console/page errors: {errors}"
        browser.close()
    print("test_animation_scrubber OK")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"FAILED: {exc}", file=sys.stderr)
        raise
