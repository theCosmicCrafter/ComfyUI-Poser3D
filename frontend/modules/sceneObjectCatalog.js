// Bundled scene-object catalog ported from seypose's Low Poly Furniture Pack integration.
// Pack credit: Burak Mescioglu, CC BY 4.0. See assets/furniture/CREDITS.txt.
(function () {
    const ASSET_BASE = "/poser3d_assets/furniture/";
    const CATEGORIES = [
        "Seating", "Tables", "Beds", "Storage", "Lighting", "Tableware",
        "Cutlery", "Drinks", "Condiments", "Tools", "Industrial"
    ];
    const ASSETS = [
    { id: "01_seating/armchair_jesse", name: "Armchair Jesse", category: "Seating", file: "01_Seating/Armchair_Jesse.glb", holdable: false },
    { id: "01_seating/armchair_lucy", name: "Armchair Lucy", category: "Seating", file: "01_Seating/Armchair_Lucy.glb", holdable: false },
    { id: "01_seating/chair_bau", name: "Chair Bau", category: "Seating", file: "01_Seating/Chair_Bau.glb", holdable: false },
    { id: "01_seating/chair_flo", name: "Chair Flo", category: "Seating", file: "01_Seating/Chair_Flo.glb", holdable: false },
    { id: "01_seating/chair_jonas", name: "Chair Jonas", category: "Seating", file: "01_Seating/Chair_Jonas.glb", holdable: false },
    { id: "01_seating/chair_vince", name: "Chair Vince", category: "Seating", file: "01_Seating/Chair_Vince.glb", holdable: false },
    { id: "01_seating/chair_yellow", name: "Chair Yellow", category: "Seating", file: "01_Seating/Chair_Yellow.glb", holdable: false },
    { id: "01_seating/sofa_jesse", name: "Sofa Jesse", category: "Seating", file: "01_Seating/Sofa_Jesse.glb", holdable: false },
    { id: "01_seating/sofa_lucy", name: "Sofa Lucy", category: "Seating", file: "01_Seating/Sofa_Lucy.glb", holdable: false },
    { id: "01_seating/sofa_lucy_long", name: "Sofa Lucy Long", category: "Seating", file: "01_Seating/Sofa_Lucy_Long.glb", holdable: false },
    { id: "01_seating/sofa_modular_corner", name: "Sofa Modular Corner", category: "Seating", file: "01_Seating/Sofa_Modular_Corner.glb", holdable: false },
    { id: "01_seating/sofa_modular_side", name: "Sofa Modular Side", category: "Seating", file: "01_Seating/Sofa_Modular_Side.glb", holdable: false },
    { id: "02_tables/coffee_table", name: "Coffee Table", category: "Tables", file: "02_Tables/Coffee_Table.glb", holdable: false },
    { id: "02_tables/coffee_table_bau", name: "Coffee Table Bau", category: "Tables", file: "02_Tables/Coffee_Table_Bau.glb", holdable: false },
    { id: "02_tables/coffee_table_large", name: "Coffee Table Large", category: "Tables", file: "02_Tables/Coffee_Table_Large.glb", holdable: false },
    { id: "02_tables/coffee_table_small", name: "Coffee Table Small", category: "Tables", file: "02_Tables/Coffee_Table_Small.glb", holdable: false },
    { id: "02_tables/side_table_focus", name: "Side Table Focus", category: "Tables", file: "02_Tables/Side_Table_Focus.glb", holdable: false },
    { id: "02_tables/table_flo", name: "Table Flo", category: "Tables", file: "02_Tables/Table_Flo.glb", holdable: false },
    { id: "02_tables/table_flo_with_drawers", name: "Table Flo With Drawers", category: "Tables", file: "02_Tables/Table_Flo_With_Drawers.glb", holdable: false },
    { id: "02_tables/table_focus", name: "Table Focus", category: "Tables", file: "02_Tables/Table_Focus.glb", holdable: false },
    { id: "03_beds/bed_bunker", name: "Bed Bunker", category: "Beds", file: "03_Beds/Bed_Bunker.glb", holdable: false },
    { id: "03_beds/bed_double", name: "Bed Double", category: "Beds", file: "03_Beds/Bed_Double.glb", holdable: false },
    { id: "03_beds/bed_loft", name: "Bed Loft", category: "Beds", file: "03_Beds/Bed_Loft.glb", holdable: false },
    { id: "03_beds/bed_single", name: "Bed Single", category: "Beds", file: "03_Beds/Bed_Single.glb", holdable: false },
    { id: "03_beds/bed_single_alt", name: "Bed Single Alt", category: "Beds", file: "03_Beds/Bed_Single_Alt.glb", holdable: false },
    { id: "04_storage/cart_block", name: "Cart Block", category: "Storage", file: "04_Storage/Cart_Block.glb", holdable: false },
    { id: "04_storage/dresser_block", name: "Dresser Block", category: "Storage", file: "04_Storage/Dresser_Block.glb", holdable: false },
    { id: "04_storage/locker_medium", name: "Locker Medium", category: "Storage", file: "04_Storage/Locker_Medium.glb", holdable: false },
    { id: "04_storage/locker_small", name: "Locker Small", category: "Storage", file: "04_Storage/Locker_Small.glb", holdable: false },
    { id: "04_storage/locker_tall", name: "Locker Tall", category: "Storage", file: "04_Storage/Locker_Tall.glb", holdable: false },
    { id: "04_storage/shelf_cat_medium", name: "Shelf Cat Medium", category: "Storage", file: "04_Storage/Shelf_Cat_Medium.glb", holdable: false },
    { id: "04_storage/shelf_cat_small", name: "Shelf Cat Small", category: "Storage", file: "04_Storage/Shelf_Cat_Small.glb", holdable: false },
    { id: "04_storage/shelf_cat_tall", name: "Shelf Cat Tall", category: "Storage", file: "04_Storage/Shelf_Cat_Tall.glb", holdable: false },
    { id: "04_storage/shelf_iris", name: "Shelf Iris", category: "Storage", file: "04_Storage/Shelf_Iris.glb", holdable: false },
    { id: "04_storage/shelf_iris_modular", name: "Shelf Iris Modular", category: "Storage", file: "04_Storage/Shelf_Iris_Modular.glb", holdable: false },
    { id: "05_lighting/ceiling_fan_ella", name: "Ceiling Fan Ella", category: "Lighting", file: "05_Lighting/Ceiling_Fan_Ella.glb", holdable: false },
    { id: "05_lighting/ceiling_fan_fancy", name: "Ceiling Fan Fancy", category: "Lighting", file: "05_Lighting/Ceiling_Fan_Fancy.glb", holdable: false },
    { id: "05_lighting/ceiling_lamp_butcher", name: "Ceiling Lamp Butcher", category: "Lighting", file: "05_Lighting/Ceiling_Lamp_Butcher.glb", holdable: false },
    { id: "05_lighting/ceiling_lamp_sphere", name: "Ceiling Lamp Sphere", category: "Lighting", file: "05_Lighting/Ceiling_Lamp_Sphere.glb", holdable: false },
    { id: "05_lighting/desk_lamp_fase", name: "Desk Lamp Fase", category: "Lighting", file: "05_Lighting/Desk_Lamp_Fase.glb", holdable: false },
    { id: "05_lighting/desk_lamp_fermi", name: "Desk Lamp Fermi", category: "Lighting", file: "05_Lighting/Desk_Lamp_Fermi.glb", holdable: false },
    { id: "05_lighting/desk_lamp_tube_large", name: "Desk Lamp Tube Large", category: "Lighting", file: "05_Lighting/Desk_Lamp_Tube_Large.glb", holdable: false },
    { id: "05_lighting/desk_lamp_tube_large_short", name: "Desk Lamp Tube Large Short", category: "Lighting", file: "05_Lighting/Desk_Lamp_Tube_Large_Short.glb", holdable: false },
    { id: "05_lighting/floor_lamp_cinema", name: "Floor Lamp Cinema", category: "Lighting", file: "05_Lighting/Floor_Lamp_Cinema.glb", holdable: false },
    { id: "05_lighting/floor_lamp_studio", name: "Floor Lamp Studio", category: "Lighting", file: "05_Lighting/Floor_Lamp_Studio.glb", holdable: false },
    { id: "06_tableware/bowl", name: "Bowl", category: "Tableware", file: "06_Tableware/Bowl.glb", holdable: true },
    { id: "06_tableware/bowl_small", name: "Bowl Small", category: "Tableware", file: "06_Tableware/Bowl_Small.glb", holdable: true },
    { id: "06_tableware/cup_afterlife", name: "Cup Afterlife", category: "Tableware", file: "06_Tableware/Cup_Afterlife.glb", holdable: true },
    { id: "06_tableware/cup_artist", name: "Cup Artist", category: "Tableware", file: "06_Tableware/Cup_Artist.glb", holdable: true },
    { id: "06_tableware/cup_bubble", name: "Cup Bubble", category: "Tableware", file: "06_Tableware/Cup_Bubble.glb", holdable: true },
    { id: "06_tableware/cup_classy", name: "Cup Classy", category: "Tableware", file: "06_Tableware/Cup_Classy.glb", holdable: true },
    { id: "06_tableware/cup_egg_medium", name: "Cup Egg Medium", category: "Tableware", file: "06_Tableware/Cup_Egg_Medium.glb", holdable: true },
    { id: "06_tableware/cup_egg_tall", name: "Cup Egg Tall", category: "Tableware", file: "06_Tableware/Cup_Egg_Tall.glb", holdable: true },
    { id: "06_tableware/cup_goblet", name: "Cup Goblet", category: "Tableware", file: "06_Tableware/Cup_Goblet.glb", holdable: true },
    { id: "06_tableware/cup_homo_medium", name: "Cup Homo Medium", category: "Tableware", file: "06_Tableware/Cup_Homo_Medium.glb", holdable: true },
    { id: "06_tableware/cup_homo_small", name: "Cup Homo Small", category: "Tableware", file: "06_Tableware/Cup_Homo_Small.glb", holdable: true },
    { id: "06_tableware/cup_homo_tall", name: "Cup Homo Tall", category: "Tableware", file: "06_Tableware/Cup_Homo_Tall.glb", holdable: true },
    { id: "06_tableware/cup_longneck", name: "Cup Longneck", category: "Tableware", file: "06_Tableware/Cup_Longneck.glb", holdable: true },
    { id: "06_tableware/cup_minimal", name: "Cup Minimal", category: "Tableware", file: "06_Tableware/Cup_Minimal.glb", holdable: true },
    { id: "06_tableware/food_tray", name: "Food Tray", category: "Tableware", file: "06_Tableware/Food_Tray.glb", holdable: true },
    { id: "06_tableware/food_tray_small", name: "Food Tray Small", category: "Tableware", file: "06_Tableware/Food_Tray_Small.glb", holdable: true },
    { id: "06_tableware/plate", name: "Plate", category: "Tableware", file: "06_Tableware/Plate.glb", holdable: true },
    { id: "06_tableware/plate_small", name: "Plate Small", category: "Tableware", file: "06_Tableware/Plate_Small.glb", holdable: true },
    { id: "07_cutlery/fork", name: "Fork", category: "Cutlery", file: "07_Cutlery/Fork.glb", holdable: true },
    { id: "07_cutlery/fork_small", name: "Fork Small", category: "Cutlery", file: "07_Cutlery/Fork_Small.glb", holdable: true },
    { id: "07_cutlery/knife_bulk_large", name: "Knife Bulk Large", category: "Cutlery", file: "07_Cutlery/Knife_Bulk_Large.glb", holdable: true },
    { id: "07_cutlery/knife_bulk_medium", name: "Knife Bulk Medium", category: "Cutlery", file: "07_Cutlery/Knife_Bulk_Medium.glb", holdable: true },
    { id: "07_cutlery/knife_bulk_small", name: "Knife Bulk Small", category: "Cutlery", file: "07_Cutlery/Knife_Bulk_Small.glb", holdable: true },
    { id: "07_cutlery/knife_minimal_large", name: "Knife Minimal Large", category: "Cutlery", file: "07_Cutlery/Knife_Minimal_Large.glb", holdable: true },
    { id: "07_cutlery/knife_minimal_medium", name: "Knife Minimal Medium", category: "Cutlery", file: "07_Cutlery/Knife_Minimal_Medium.glb", holdable: true },
    { id: "07_cutlery/knife_minimal_small", name: "Knife Minimal Small", category: "Cutlery", file: "07_Cutlery/Knife_Minimal_Small.glb", holdable: true },
    { id: "07_cutlery/knife_set", name: "Knife Set", category: "Cutlery", file: "07_Cutlery/Knife_Set.glb", holdable: true },
    { id: "07_cutlery/knife_sport_large", name: "Knife Sport Large", category: "Cutlery", file: "07_Cutlery/Knife_Sport_Large.glb", holdable: true },
    { id: "07_cutlery/knife_sport_medium", name: "Knife Sport Medium", category: "Cutlery", file: "07_Cutlery/Knife_Sport_Medium.glb", holdable: true },
    { id: "07_cutlery/knife_sport_small", name: "Knife Sport Small", category: "Cutlery", file: "07_Cutlery/Knife_Sport_Small.glb", holdable: true },
    { id: "07_cutlery/spoon", name: "Spoon", category: "Cutlery", file: "07_Cutlery/Spoon.glb", holdable: true },
    { id: "07_cutlery/spoon_small", name: "Spoon Small", category: "Cutlery", file: "07_Cutlery/Spoon_Small.glb", holdable: true },
    { id: "08_drinks/drink_bottle", name: "Drink Bottle", category: "Drinks", file: "08_Drinks/Drink_Bottle.glb", holdable: true },
    { id: "08_drinks/drink_can_medium", name: "Drink Can Medium", category: "Drinks", file: "08_Drinks/Drink_Can_Medium.glb", holdable: true },
    { id: "08_drinks/drink_can_tall", name: "Drink Can Tall", category: "Drinks", file: "08_Drinks/Drink_Can_Tall.glb", holdable: true },
    { id: "08_drinks/drink_champagne", name: "Drink Champagne", category: "Drinks", file: "08_Drinks/Drink_Champagne.glb", holdable: true },
    { id: "08_drinks/drink_cola", name: "Drink Cola", category: "Drinks", file: "08_Drinks/Drink_Cola.glb", holdable: true },
    { id: "08_drinks/drink_rick", name: "Drink Rick", category: "Drinks", file: "08_Drinks/Drink_Rick.glb", holdable: true },
    { id: "08_drinks/drink_wine", name: "Drink Wine", category: "Drinks", file: "08_Drinks/Drink_Wine.glb", holdable: true },
    { id: "09_condiments/ketchup_bottle", name: "Ketchup Bottle", category: "Condiments", file: "09_Condiments/Ketchup_Bottle.glb", holdable: true },
    { id: "09_condiments/mayonnaise_bottle", name: "Mayonnaise Bottle", category: "Condiments", file: "09_Condiments/Mayonnaise_Bottle.glb", holdable: true },
    { id: "09_condiments/pepper_shaker", name: "Pepper Shaker", category: "Condiments", file: "09_Condiments/Pepper_Shaker.glb", holdable: true },
    { id: "09_condiments/salt_shaker", name: "Salt Shaker", category: "Condiments", file: "09_Condiments/Salt_Shaker.glb", holdable: true },
    { id: "10_tools/axe_long", name: "Axe Long", category: "Tools", file: "10_Tools/Axe_Long.glb", holdable: true },
    { id: "10_tools/axe_medium", name: "Axe Medium", category: "Tools", file: "10_Tools/Axe_Medium.glb", holdable: true },
    { id: "10_tools/axe_short", name: "Axe Short", category: "Tools", file: "10_Tools/Axe_Short.glb", holdable: true },
    { id: "10_tools/hammer_bulk", name: "Hammer Bulk", category: "Tools", file: "10_Tools/Hammer_Bulk.glb", holdable: true },
    { id: "10_tools/hammer_classic", name: "Hammer Classic", category: "Tools", file: "10_Tools/Hammer_Classic.glb", holdable: true },
    { id: "10_tools/hammer_fine", name: "Hammer Fine", category: "Tools", file: "10_Tools/Hammer_Fine.glb", holdable: true },
    { id: "10_tools/shovel_long", name: "Shovel Long", category: "Tools", file: "10_Tools/Shovel_Long.glb", holdable: true },
    { id: "10_tools/shovel_medium", name: "Shovel Medium", category: "Tools", file: "10_Tools/Shovel_Medium.glb", holdable: true },
    { id: "11_industrial/barrel_cat", name: "Barrel Cat", category: "Industrial", file: "11_Industrial/Barrel_Cat.glb", holdable: false },
    { id: "11_industrial/barrel_cat_closed", name: "Barrel Cat Closed", category: "Industrial", file: "11_Industrial/Barrel_Cat_Closed.glb", holdable: false },
    { id: "11_industrial/barrel_yellow", name: "Barrel Yellow", category: "Industrial", file: "11_Industrial/Barrel_Yellow.glb", holdable: false },
    { id: "11_industrial/barrel_yellow_closed", name: "Barrel Yellow Closed", category: "Industrial", file: "11_Industrial/Barrel_Yellow_Closed.glb", holdable: false },
    { id: "11_industrial/fire_extinguisher_small", name: "Fire Extinguisher Small", category: "Industrial", file: "11_Industrial/Fire_Extinguisher_Small.glb", holdable: true },
    { id: "11_industrial/fire_extinguisher_tall", name: "Fire Extinguisher Tall", category: "Industrial", file: "11_Industrial/Fire_Extinguisher_Tall.glb", holdable: true },
    ];

    const byId = new Map(ASSETS.map((asset) => [asset.id, asset]));
    const select = document.getElementById("scene-object-select");
    const addButton = document.getElementById("btn-add-scene-object");

    function assetUrl(asset) {
        return ASSET_BASE + asset.file.split("/").map(encodeURIComponent).join("/");
    }

    function populateSelect() {
        if (!select || select.options.length) return;
        CATEGORIES.forEach((category) => {
            const group = document.createElement("optgroup");
            group.label = category;
            ASSETS.filter((asset) => asset.category === category).forEach((asset) => {
                const option = document.createElement("option");
                option.value = asset.id;
                option.textContent = asset.name + (asset.holdable ? " (holdable)" : "");
                group.appendChild(option);
            });
            select.appendChild(group);
        });
    }

    function horizontalFootprint(item) {
        if (item.isPoserCharacter) {
            item.root.updateMatrixWorld(true);
            const position = new THREE.Vector3();
            let minX = Infinity;
            let maxX = -Infinity;
            let minZ = Infinity;
            let maxZ = -Infinity;
            item.root.traverse((node) => {
                if (!node.isBone) return;
                node.getWorldPosition(position);
                minX = Math.min(minX, position.x);
                maxX = Math.max(maxX, position.x);
                minZ = Math.min(minZ, position.z);
                maxZ = Math.max(maxZ, position.z);
            });
            if (minX <= maxX && minZ <= maxZ) {
                const skinMargin = 0.1;
                return {
                    x: (minX + maxX) * 0.5,
                    z: (minZ + maxZ) * 0.5,
                    halfWidth: Math.max((maxX - minX) * 0.5 + skinMargin, 0.28),
                    halfDepth: Math.max((maxZ - minZ) * 0.5 + skinMargin, 0.28)
                };
            }
        }
        const box = new THREE.Box3().setFromObject(item.root);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        return {
            x: center.x,
            z: center.z,
            halfWidth: Math.max(size.x, 0.08) * 0.5,
            halfDepth: Math.max(size.z, 0.08) * 0.5
        };
    }

    function spawnPosition(asset, options, item, anchorOverride = null) {
        if (Array.isArray(options.position) && options.position.length >= 3) return null;
        const anchorItem = anchorOverride?.isPoserCharacter ? anchorOverride :
            (typeof builtInCharacters === "function" ? builtInCharacters()[0] : null);
        const anchorX = anchorItem?.root?.position?.x || 0;
        const anchorZ = anchorItem?.root?.position?.z || 0;
        const footprint = horizontalFootprint(item);
        const obstacles = sceneRegistry
            .filter((entry) => entry !== item && entry.root?.visible !== false && !entry.attachment)
            .map(horizontalFootprint);
        const goldenAngle = 2.399963229728653;
        const baseRadius = asset.holdable ? 0.45 : 1.05;
        let fallback = null;
        for (let index = 0; index < 48; index += 1) {
            const radius = baseRadius + Math.floor(index / 8) * 0.45;
            const angle = index * goldenAngle;
            const candidate = {
                x: anchorX + Math.sin(angle) * radius,
                z: anchorZ + Math.cos(angle) * radius
            };
            fallback = candidate;
            const clear = obstacles.every((obstacle) => {
                const dx = Math.abs(candidate.x - obstacle.x);
                const dz = Math.abs(candidate.z - obstacle.z);
                return dx >= footprint.halfWidth + obstacle.halfWidth + 0.08 ||
                    dz >= footprint.halfDepth + obstacle.halfDepth + 0.08;
            });
            if (clear) return candidate;
        }
        return fallback;
    }

    function spawn(assetId, options = {}) {
        const asset = byId.get(assetId);
        if (!asset) return Promise.resolve(null);
        const anchorOverride = activeItem?.isPoserCharacter ? activeItem : null;
        return new Promise((resolve) => {
            gltfLoader.load(assetUrl(asset), (gltf) => {
                const item = insertGLTFIntoScene(
                    gltf,
                    asset.name,
                    false,
                    `scene_object_${asset.id.replace(/[^a-z0-9]+/gi, "_")}`,
                    null,
                    asset.file.split("/").pop(),
                    { markDirty: false, autoRigObjectKind: "scene_object" }
                );
                if (!item) {
                    resolve(null);
                    return;
                }
                item.catalogAssetId = asset.id;
                item.catalogKind = "furniture";
                item.semanticTag = asset.category.toLowerCase();
                item.role = asset.holdable ? "holdable prop" : "scene furniture";
                item.description = `Low Poly Furniture Pack asset by Burak Mescioglu (CC BY 4.0): ${asset.name}.`;
                if (typeof updateFacingControls === "function") updateFacingControls();
                const placement = spawnPosition(asset, options, item, anchorOverride);
                if (placement) {
                    item.root.position.x = placement.x;
                    item.root.position.z = placement.z;
                }
                if (Array.isArray(options.position) && options.position.length >= 3) {
                    item.root.position.fromArray(options.position.slice(0, 3));
                }
                if (Array.isArray(options.quaternion) && options.quaternion.length >= 4) {
                    item.root.quaternion.fromArray(options.quaternion.slice(0, 4));
                }
                if (Array.isArray(options.scale) && options.scale.length >= 3) {
                    item.root.scale.fromArray(options.scale.slice(0, 3));
                }
                if (options.objectId && typeof adoptObjectId === "function") adoptObjectId(item, options.objectId);
                item.root.updateMatrixWorld(true);
                if (options.markDirty !== false && typeof markSceneDirty === "function") markSceneDirty();
                resolve(item);
            }, undefined, (error) => {
                console.warn(`3D Poser scene object load failed for ${asset.name}:`, error);
                if (typeof showStatus === "function") showStatus(`Could not load ${asset.name}`, "error");
                resolve(null);
            });
        });
    }

    populateSelect();
    if (addButton && select) {
        addButton.addEventListener("click", () => {
            spawn(select.value).then((item) => {
                if (item && typeof showStatus === "function") showStatus(`${assetName(item.catalogAssetId)} added`);
            });
        });
    }

    function assetName(assetId) {
        return byId.get(assetId)?.name || "Scene object";
    }

    window.Poser3DSceneObjects = {
        assets: () => ASSETS.map((asset) => ({ ...asset })),
        categories: () => CATEGORIES.slice(),
        get: (assetId) => byId.get(assetId) || null,
        spawn
    };
}());
