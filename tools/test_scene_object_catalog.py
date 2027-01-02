import argparse
import json
from pathlib import Path

from playwright.sync_api import sync_playwright


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8194")
    args = parser.parse_args()
    base_url = args.base_url.rstrip("/")

    repo_root = Path(__file__).resolve().parents[1]
    glb_count = len(list((repo_root / "assets" / "furniture").glob("*/*.glb")))
    assert glb_count == 102, glb_count
    assert (repo_root / "assets" / "furniture" / "CREDITS.txt").is_file()
    assert (repo_root / "assets" / "furniture" / "MANIFEST.csv").is_file()

    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1200, "height": 850})
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base_url + "/poser3d_ui/index.html?scene-object-catalog=1", timeout=90000)
        page.wait_for_load_state("networkidle", timeout=90000)
        page.evaluate("""() => {
            const toggle = document.getElementById('autosync-toggle');
            if (toggle?.checked) toggle.click();
        }""")
        if page.locator("#btn-quickstart-close").count():
            page.click("#btn-quickstart-close", force=True)
        page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)

        catalog = page.evaluate("""() => ({
            assets: window.Poser3DSceneObjects.assets().length,
            categories: window.Poser3DSceneObjects.categories(),
            options: document.querySelectorAll('#scene-object-select option').length,
            groups: document.querySelectorAll('#scene-object-select optgroup').length,
            credit: document.querySelector('.scene-object-credit')?.textContent || ''
        })""")
        assert catalog["assets"] == 102, catalog
        assert catalog["options"] == 102, catalog
        assert catalog["groups"] == 11, catalog
        assert len(catalog["categories"]) == 11, catalog
        assert "Burak Mescioglu" in catalog["credit"] and "CC BY 4.0" in catalog["credit"], catalog

        page.set_viewport_size({"width": 360, "height": 360})
        page.wait_for_timeout(250)
        page.evaluate("""() => {
            document.getElementById('scene-object-select')?.closest('details')?.setAttribute('open', '');
            const panel = document.querySelector('.scene-panel');
            if (!panel.classList.contains('scene-panel-open')) panel.classList.add('scene-panel-open');
        }""")
        page.locator("#btn-add-scene-object").scroll_into_view_if_needed()
        page.wait_for_timeout(100)
        compact_layout = page.evaluate("""() => {
            const panel = document.querySelector('.scene-panel').getBoundingClientRect();
            const button = document.getElementById('btn-add-scene-object').getBoundingClientRect();
            return {
                buttonInside: button.top >= panel.top - 0.5 && button.bottom <= panel.bottom + 0.5,
                overflow: getComputedStyle(document.querySelector('.scene-panel')).overflowY,
                panel: { top: panel.top, bottom: panel.bottom },
                button: { top: button.top, bottom: button.bottom },
                listHeight: document.querySelector('.scene-list').getBoundingClientRect().height
            };
        }""")
        assert compact_layout["overflow"] == "auto", compact_layout
        assert compact_layout["buttonInside"], compact_layout
        assert compact_layout["listHeight"] >= 80, compact_layout
        page.set_viewport_size({"width": 1200, "height": 850})
        page.wait_for_timeout(100)

        corner_placement = page.evaluate("""() => window.Poser3DPrimitives.add('box', {
            position: [0.5, 0, 0.95],
            markDirty: false,
            announce: false
        }) && window.Poser3DSceneObjects.spawn('05_lighting/desk_lamp_fase').then((lamp) => {
            const box = sceneRegistry.find((entry) => entry.primitiveType === 'box');
            const boxBounds = new THREE.Box3().setFromObject(box.root);
            const lampBounds = new THREE.Box3().setFromObject(lamp.root);
            const overlapX = Math.max(0, Math.min(boxBounds.max.x, lampBounds.max.x) - Math.max(boxBounds.min.x, lampBounds.min.x));
            const overlapZ = Math.max(0, Math.min(boxBounds.max.z, lampBounds.max.z) - Math.max(boxBounds.min.z, lampBounds.min.z));
            const result = {
                overlapX,
                overlapZ,
                horizontalOverlap: overlapX > 0 && overlapZ > 0,
                lamp: lamp.root.position.toArray()
            };
            removeRegistryItem(lamp);
            removeRegistryItem(box);
            return result;
        })""")
        assert not corner_placement["horizontalOverlap"], corner_placement

        page.evaluate("() => window.Poser3DHistory.reset()")
        page.wait_for_timeout(100)
        quiet_spawn = page.evaluate("""() => window.Poser3DSceneObjects.spawn('06_tableware/bowl', { markDirty: false }).then((item) => Boolean(item))""")
        assert quiet_spawn
        page.wait_for_timeout(100)
        quiet_history = page.evaluate("() => window.Poser3DHistory.debugInfo()")
        assert quiet_history["entries"] == 0, quiet_history

        page.evaluate("""() => {
            document.getElementById('scene-object-select')?.closest('details')?.setAttribute('open', '');
        }""")
        page.select_option("#scene-object-select", "01_seating/chair_jonas")
        page.click("#btn-add-scene-object")
        page.wait_for_function("""() => window.Poser3DSceneMetadata.build('catalog-test').objects.some(
            (object) => object.catalog_asset_id === '01_seating/chair_jonas'
        )""", timeout=10000)

        spawned = page.evaluate("""() => {
            const item = sceneRegistry.find((entry) => entry.catalogAssetId === '01_seating/chair_jonas');
            const box = new THREE.Box3().setFromObject(item.root);
            const metadata = window.Poser3DSceneMetadata.build('catalog-test');
            const object = metadata.objects.find((entry) => entry.catalog_asset_id === item.catalogAssetId);
            return {
                id: item.id,
                object,
                bottomY: box.min.y,
                meshCount: (() => { let count = 0; item.root.traverse((child) => { if (child.isMesh) count += 1; }); return count; })(),
                position: item.root.position.toArray()
            };
        }""")
        assert spawned["meshCount"] > 0, spawned
        assert abs(spawned["bottomY"]) < 0.02, spawned
        assert spawned["object"]["catalog_kind"] == "furniture", spawned
        assert spawned["object"]["semantic_tag"] == "seating", spawned
        assert spawned["object"]["role"] == "scene furniture", spawned
        assert spawned["object"]["object_id"] == spawned["id"], spawned
        metadata_controls = page.evaluate("""() => ({
            tag: document.getElementById('object-tag-input')?.value,
            role: document.getElementById('object-role-input')?.value,
            description: document.getElementById('object-description-input')?.value
        })""")
        assert metadata_controls["tag"] == "seating", metadata_controls
        assert metadata_controls["role"] == "scene furniture", metadata_controls
        assert "Burak Mescioglu" in metadata_controls["description"], metadata_controls

        table_placement = page.evaluate("""() => window.Poser3DSceneObjects.spawn('02_tables/coffee_table').then((table) => {
            const chair = sceneRegistry.find((entry) => entry.catalogAssetId === '01_seating/chair_jonas');
            const chairBox = new THREE.Box3().setFromObject(chair.root);
            const tableBox = new THREE.Box3().setFromObject(table.root);
            const overlapX = Math.max(0, Math.min(chairBox.max.x, tableBox.max.x) - Math.max(chairBox.min.x, tableBox.min.x));
            const overlapZ = Math.max(0, Math.min(chairBox.max.z, tableBox.max.z) - Math.max(chairBox.min.z, tableBox.min.z));
            const result = {
                overlapX,
                overlapZ,
                horizontalOverlap: overlapX > 0 && overlapZ > 0,
                chair: chair.root.position.toArray(),
                table: table.root.position.toArray()
            };
            removeRegistryItem(table);
            return result;
        })""")
        assert not table_placement["horizontalOverlap"], table_placement

        restore_state = page.evaluate("""() => {
            const item = sceneRegistry.find((entry) => entry.catalogAssetId === '01_seating/chair_jonas');
            item.root.position.x += 0.37;
            item.root.rotation.y = 0.41;
            item.root.scale.setScalar(1.12);
            item.root.updateMatrixWorld(true);
            const metadata = JSON.parse(JSON.stringify(window.Poser3DSceneMetadata.build('catalog-test')));
            const object = metadata.objects.find((entry) => entry.catalog_asset_id === item.catalogAssetId);
            removeRegistryItem(item);
            window.Poser3DHistory.reset();
            window.postMessage({ type: 'poser3d:restore_scene', scene: metadata }, '*');
            return { objectId: item.id, object };
        }""")
        page.wait_for_function(
            """(objectId) => {
                const objects = window.Poser3DSceneMetadata.build('catalog-test').objects;
                return objects.some((object) => object.object_id === objectId && object.catalog_asset_id === '01_seating/chair_jonas');
            }""",
            arg=restore_state["objectId"],
            timeout=12000,
        )
        restored = page.evaluate("""(objectId) => {
            const item = sceneRegistry.find((entry) => String(entry.id) === objectId);
            return item ? {
                position: item.root.position.toArray(),
                quaternion: item.root.quaternion.toArray(),
                scale: item.root.scale.toArray(),
                catalogAssetId: item.catalogAssetId,
                catalogKind: item.catalogKind
            } : null;
        }""", restore_state["objectId"])
        assert restored, restored
        assert restored["catalogAssetId"] == "01_seating/chair_jonas", restored
        assert restored["catalogKind"] == "furniture", restored
        assert all(abs(a - b) < 0.001 for a, b in zip(restored["position"], restore_state["object"]["position"])), {
            "restored": restored,
            "expected": restore_state["object"],
        }
        assert all(abs(a - b) < 0.001 for a, b in zip(restored["scale"], restore_state["object"]["scale"])), {
            "restored": restored,
            "expected": restore_state["object"],
        }

        # Workflow restoration performs one final reconcile a second after the
        # first successful pass; wait for it before adding an object outside
        # the restored snapshot.
        page.wait_for_timeout(1150)
        holdable = page.evaluate("""() => window.Poser3DSceneObjects.spawn('06_tableware/cup_classy').then((item) => item ? {
            id: item.id,
            role: item.role,
            semanticTag: item.semanticTag,
            bottomY: new THREE.Box3().setFromObject(item.root).min.y
        } : null)""")
        assert holdable and holdable["role"] == "holdable prop", holdable
        assert holdable["semanticTag"] == "tableware", holdable
        assert abs(holdable["bottomY"]) < 0.02, holdable

        attachment = page.evaluate("""(objectId) => {
            const created = window.Poser3DConstraints.createAttachment(objectId, 'left_hand');
            return {
                created,
                serialized: window.Poser3DConstraints.list().filter((entry) => entry.type === 'attachment' && entry.object_id === String(objectId))
            };
        }""", holdable["id"])
        assert attachment["created"].get("ok"), attachment
        assert len(attachment["serialized"]) == 1, attachment

        page.evaluate("() => window.Poser3DHistory.reset()")
        page.wait_for_timeout(100)
        duplicate = page.evaluate("""() => window.Poser3DSceneObjects.spawn('01_seating/chair_jonas').then((item) => item ? {
            id: item.id,
            x: item.root.position.x
        } : null)""")
        assert duplicate and duplicate["id"], duplicate
        page.evaluate("() => window.Poser3DHistory.commit()")
        assert page.evaluate("() => window.Poser3DHistory.canUndo()")
        page.evaluate("() => window.Poser3DHistory.undo()")
        page.wait_for_function("""() => sceneRegistry.filter(
            (entry) => entry.catalogAssetId === '01_seating/chair_jonas'
        ).length === 1""", timeout=5000)
        duplicate_undo = page.evaluate("""() => sceneRegistry
            .filter((entry) => entry.catalogAssetId === '01_seating/chair_jonas')
            .map((entry) => entry.id)""")
        assert duplicate["id"] not in duplicate_undo, duplicate_undo

        anchor_page = browser.new_page(viewport={"width": 1000, "height": 700})
        anchor_page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        anchor_page.on("pageerror", lambda e: errors.append(str(e)))
        anchor_page.goto(base_url + "/poser3d_ui/index.html?scene-object-anchor=1", timeout=90000)
        anchor_page.wait_for_load_state("networkidle", timeout=90000)
        if anchor_page.locator("#btn-quickstart-close").count():
            anchor_page.click("#btn-quickstart-close", force=True)
        anchor_page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)
        anchor_placement = anchor_page.evaluate("""async () => {
            setDesiredCharacterCount(2);
            enforceCharacterCount(2);
            await new Promise((resolve) => {
                const timer = setInterval(() => {
                    if (builtInCharacters().length >= 2) {
                        clearInterval(timer);
                        resolve();
                    }
                }, 50);
            });
            const first = builtInCharacters()[0];
            const second = builtInCharacters()[1];
            setActiveItem(second);
            const item = await window.Poser3DSceneObjects.spawn('01_seating/chair_jonas');
            const distance = (root) => Math.hypot(
                item.root.position.x - root.position.x,
                item.root.position.z - root.position.z
            );
            return {
                item: item.root.position.toArray(),
                first: first.root.position.toArray(),
                second: second.root.position.toArray(),
                distFirst: distance(first.root),
                distSecond: distance(second.root)
            };
        }""")
        assert anchor_placement["distSecond"] < anchor_placement["distFirst"], anchor_placement
        anchor_page.close()

        rotated_page = browser.new_page(viewport={"width": 1000, "height": 700})
        rotated_page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        rotated_page.on("pageerror", lambda e: errors.append(str(e)))
        rotated_page.goto(base_url + "/poser3d_ui/index.html?scene-object-rotated=1", timeout=90000)
        rotated_page.wait_for_load_state("networkidle", timeout=90000)
        if rotated_page.locator("#btn-quickstart-close").count():
            rotated_page.click("#btn-quickstart-close", force=True)
        rotated_page.wait_for_function("builtInCharacters().length >= 1", timeout=15000)
        rotated_bed = rotated_page.evaluate("""async () => {
            const character = builtInCharacters()[0];
            character.root.rotation.y = 75 * Math.PI / 180;
            character.root.updateMatrixWorld(true);
            const bed = await window.Poser3DSceneObjects.spawn('03_beds/bed_loft');
            const bounds = new THREE.Box3().setFromObject(bed.root);
            const overlappingBones = [];
            character.root.traverse((node) => {
                if (!node.isBone) return;
                const point = node.getWorldPosition(new THREE.Vector3());
                if (point.x >= bounds.min.x && point.x <= bounds.max.x &&
                        point.z >= bounds.min.z && point.z <= bounds.max.z) {
                    overlappingBones.push(node.name);
                }
            });
            return {
                bed: bed.root.position.toArray(),
                overlappingBones
            };
        }""")
        assert not rotated_bed["overlappingBones"], rotated_bed
        rotated_page.close()

        result = {
            "catalog": catalog,
            "spawned": spawned,
            "restored": restored,
            "holdable": holdable,
            "attachment": attachment,
            "console_errors": errors,
        }
        print(json.dumps(result, indent=2))
        browser.close()
        assert not errors, errors


if __name__ == "__main__":
    main()
