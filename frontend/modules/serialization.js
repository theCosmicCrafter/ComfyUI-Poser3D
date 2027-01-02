// ============================================================
// SCENE METADATA — JSON metadata sent alongside the rendered pose
// ============================================================
function metadataNumber(value, digits = 4) {
    const number = Number(value);
    return Number.isFinite(number) ? +number.toFixed(digits) : 0;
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

function cameraMetadata() {
    const offset = camera.position.clone().sub(controls.target);
    const distance = Math.max(offset.length(), 0.0001);
    const azimuth = THREE.MathUtils.radToDeg(Math.atan2(offset.x, offset.z));
    const elevation = THREE.MathUtils.radToDeg(Math.asin(offset.y / distance));
    return {
        position: vectorMetadata(camera.position),
        target: vectorMetadata(controls.target),
        azimuth: metadataNumber(azimuth, 2),
        elevation: metadataNumber(elevation, 2),
        distance: metadataNumber(distance, 3),
        fov: metadataNumber(camera.fov, 2)
    };
}

function renderCameraMetadata() {
    syncRenderCameraState();
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(renderCamera.quaternion);
    const elevation = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(-forward.y, -1, 1)));
    return {
        locked: renderCameraLocked,
        position: vectorMetadata(renderCamera.position),
        quaternion: quaternionMetadata(renderCamera.quaternion),
        elevation: metadataNumber(elevation, 2),
        fov: metadataNumber(renderCamera.fov, 2),
        zoom: metadataNumber(renderCamera.zoom || 1, 4),
        ortho_half_height: renderCamera.isOrthographicCamera
            ? metadataNumber(renderCamera.userData?.poser3dLockedOrthoHalfHeight || renderCamera.top || 0, 4)
            : undefined,
        aspect: metadataNumber(renderCamera.aspect, 5)
    };
}

function objectMetadata() {
    return sceneRegistry.map((item) => {
        const bonePose = captureBonePose(item.root);
        const morphTargetState = window.Poser3DMorphTargets?.serializeState?.(item);
        const proportions = window.Poser3DProportions?.serialize?.(item);
        const animationState = window.Poser3DAnimation?.serializeItemState?.(item);
        const camFacingDeg = item.isPoserCharacter
            ? (window.Poser3DFacing?.cameraYawDegrees ? window.Poser3DFacing.cameraYawDegrees(item, renderCamera) : objectYawDegrees(item))
            : null;
        return {
            object_id: String(item.id),
            name: item.name,
            root_name: item.root.name || item.name,
            asset_id: item.assetId || null,
            is_character: item.isPoserCharacter === true,
            body_variant: item.isPoserCharacter ? item.bodyVariant : null,
            character_index: item.isPoserCharacter ? item.characterIndex : null,
            primitive_type: item.primitiveType || null,
            catalog_asset_id: item.catalogAssetId || undefined,
            catalog_kind: item.catalogKind || undefined,
            semantic_tag: objectSemanticTag(item),
            role: cleanObjectText(item.role, 80) || null,
            description: cleanObjectText(item.description, 240) || null,
            locked: item.locked === true,
            pose_label: item.isPoserCharacter ? (item.poseLabel || null) : null,
            world_facing_degrees: item.isPoserCharacter ? objectYawDegrees(item) : null,
            facing_degrees: camFacingDeg,
            facing_label: item.isPoserCharacter ? facingLabel(camFacingDeg) : null,
            visible: item.root.visible !== false,
            spatial: window.Poser3DControlPasses?.projectObjectSpatial?.(item, renderCamera, targetWidth, targetHeight) || undefined,
            material_mode: currentMaterialMode(),
            asset_report: item.assetReport || undefined,
            animation_clip_count: Array.isArray(item.animationClips) ? item.animationClips.length : 0,
            animation_state: animationState,
            bone_map: item.boneMap && Object.keys(item.boneMap).length ? { ...item.boneMap } : undefined,
            auto_rig: window.Poser3DAutoRigBinding?.serialize?.(item) || undefined,
            morph_target_weights: morphTargetState?.weights,
            morph_target_mesh_weights: morphTargetState?.mesh_weights,
            proportions,
            proportion_position_base: proportions && item.proportionPositionBase ? item.proportionPositionBase : undefined,
            proportion_scale_base: proportions && item.proportionScaleBase ? item.proportionScaleBase : undefined,
            position: vectorMetadata(item.root.position),
            quaternion: quaternionMetadata(item.root.quaternion),
            scale: vectorMetadata(item.root.scale),
            bone_pose: bonePose.length ? bonePose : undefined
        };
    });
}

function buildPromptHint(camera, objects, rig, lens, lighting) {
    const parts = [
        "Preserve the exact body pose, body orientation, viewpoint, perspective, framing, scale, grounding, object placement, and occlusions from the visual control references."
    ];
    const visibleObjects = objects.filter((object) => object.visible !== false);
    const visibleCharacters = visibleObjects
        .filter((object) => object.is_character)
        .sort((a, b) => (a.character_index || 0) - (b.character_index || 0));
    if (visibleCharacters.length > 0) {
        const count = visibleCharacters.length;
        parts.push(`Use exactly ${count} human figure${count === 1 ? "" : "s"}; do not add extra people, crowd members, reflections, or background passersby.`);
        if (count > 1) {
            parts.push("Preserve the distinct pose, order, spacing, orientation, and occlusion relationship of every controlled character.");
        }
        const facing = visibleCharacters.map((object, index) => `character ${object.character_index || index + 1}: ${object.facing_label || "front view"}`).join("; ");
        parts.push(`Facing guidance: ${facing}.`);

        const heights = visibleCharacters
            .filter((object) => object.spatial?.in_frame !== false)
            .map((object) => Number(object.spatial?.normalized_bbox?.height))
            .filter((height) => Number.isFinite(height) && height > 0);
        if (heights.length > 0) {
            const maxHeight = Math.max(...heights);
            let shotLabel = "full-body / medium-wide shot";
            if (maxHeight < 0.35) {
                shotLabel = "distant wide shot (figures appear small within a wide environment — do not zoom in or crop tightly)";
            } else if (maxHeight < 0.62) {
                shotLabel = "wide / full-length establishing shot (keep full figures with generous surrounding space around head and feet)";
            } else if (maxHeight > 0.90) {
                shotLabel = "close-up / tight framing";
            }
            const isOrtho = Boolean(window.Poser3DCameraViews?.getState?.()?.orthographic || (typeof renderCamera !== "undefined" && renderCamera?.isOrthographicCamera));
            let lensPart = "";
            if (isOrtho) {
                lensPart = " in orthographic projection";
            } else {
                let focalMm = Number(lens?.focal_length_mm);
                if (typeof renderCameraLocked !== "undefined" && renderCameraLocked && typeof renderCamera !== "undefined" && Number.isFinite(renderCamera?.fov) && renderCamera.fov >= 1 && renderCamera.fov <= 170) {
                    focalMm = 12.0 / Math.tan(THREE.MathUtils.degToRad(renderCamera.fov) * 0.5);
                }
                if (Number.isFinite(focalMm) && focalMm > 0) {
                    lensPart = ` at ${Math.round(focalMm)}mm ${focalMm <= 35 ? "wide-angle " : focalMm >= 80 ? "telephoto " : ""}lens perspective`;
                }
            }
            parts.push(`Framing guidance: ${shotLabel}${lensPart}; preserve this exact camera distance and margins without zooming in or recropping.`);
        }

        const viewParts = [];
        const elev = Number(camera?.elevation);
        if (Number.isFinite(elev)) {
            if (elev >= 45) viewParts.push("steep overhead / bird's-eye camera angle");
            else if (elev >= 18) viewParts.push("high-angle camera looking downward");
            else if (elev <= -14) viewParts.push("low-angle camera looking upward");
            else viewParts.push("eye-level camera angle");
        }
        const labels = visibleCharacters.map((object) => String(object.facing_label || "")).filter(Boolean);
        const uniqueLabels = [...new Set(labels)];
        if (uniqueLabels.length === 1) {
            const shared = uniqueLabels[0];
            if (shared === "back view") {
                viewParts.push("viewed directly from behind (back of head, hair, shoulders, and back facing the camera; face turned away from camera)");
            } else if (shared === "rear three-quarter view") {
                viewParts.push("rear three-quarter angle viewed from behind and to the side (back of head and shoulders prominent; subject turned away from the camera, do not turn the subject to face forward)");
            } else if (shared === "side view") {
                viewParts.push("side profile angle viewed from the side");
            } else if (shared === "three-quarter view") {
                viewParts.push("front three-quarter angle");
            }
        }
        if (viewParts.length > 0) {
            parts.push(`Camera viewpoint: ${viewParts.join(", ")}.`);
        }
    }

    const inFrameBoxes = visibleObjects
        .filter((object) => object.spatial?.in_frame !== false && object.spatial?.normalized_bbox)
        .map((object) => object.spatial.normalized_bbox)
        .filter((bbox) => Number.isFinite(bbox.x0) && Number.isFinite(bbox.x1) && Number.isFinite(bbox.y0) && Number.isFinite(bbox.y1));
    if (inFrameBoxes.length > 0) {
        const minX = Math.max(0, Math.min(...inFrameBoxes.map((b) => b.x0)));
        const maxX = Math.min(1, Math.max(...inFrameBoxes.map((b) => b.x1)));
        const minY = Math.max(0, Math.min(...inFrameBoxes.map((b) => b.y0)));
        const maxY = Math.min(1, Math.max(...inFrameBoxes.map((b) => b.y1)));
        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;
        const placementParts = [];
        if (cx < 0.40) placementParts.push("positioned on the left side of the frame, leaving open room space on the right; keep this exact off-center room layout without recentering");
        else if (cx > 0.60) placementParts.push("positioned on the right side of the frame, leaving open room space on the left; keep this exact off-center room layout without recentering");
        if (cy > 0.62) placementParts.push("placed in the lower portion of the frame with tall upper room space above");
        else if (cy < 0.38) placementParts.push("placed in the upper portion of the frame with open floor space below");
        if (placementParts.length > 0) {
            parts.push(`Room placement: subject and scene elements ${placementParts.join(" and ")}.`);
        }
    }

    if (visibleObjects.length > visibleCharacters.length) {
        parts.push(visibleCharacters.length ? "Keep the controlled character arrangement in the same spatial relationship to the other scene objects." : "Preserve the arrangement, scale, orientation, and occlusions of the controlled scene objects.");
        const visibleProps = visibleObjects.filter((object) => !object.is_character);
        const occludingProps = [];
        visibleProps.forEach((prop) => {
            const propNear = Number(prop.spatial?.depth_range?.near);
            const pb = prop.spatial?.normalized_bbox;
            if (!Number.isFinite(propNear) || !pb) return;
            const occludesChar = visibleCharacters.some((char) => {
                const charNear = Number(char.spatial?.depth_range?.near);
                const cb = char.spatial?.normalized_bbox;
                if (!Number.isFinite(charNear) || !cb) return false;
                const overlaps = pb.x0 < cb.x1 && pb.x1 > cb.x0 && pb.y0 < cb.y1 && pb.y1 > cb.y0;
                return overlaps && propNear < charNear - 0.05;
            });
            if (occludesChar) {
                const label = prop.semantic_tag && prop.semantic_tag !== "object" ? prop.semantic_tag : (prop.name || "foreground prop");
                if (!occludingProps.includes(label)) occludingProps.push(label);
            }
        });
        if (occludingProps.length > 0) {
            const joined = occludingProps.join(", ");
            parts.push(`Occlusion guidance: foreground ${joined} stands closer to the camera and partially occludes the character behind/seated in it; keep the ${joined} in front rather than bringing hidden limbs forward.`);
        }
    }
    const camRelLight = lighting?.camera_relative;
    if (camRelLight?.light_label && camRelLight?.shadow_label) {
        parts.push(`Lighting guidance: directional key light from the ${camRelLight.light_label}, casting grounded shadows toward the ${camRelLight.shadow_label}.`);
    }
    return parts.join("\n");
}

function buildSceneMetadata(nodeId, options = {}) {
    const includePortableAssets = options.includePortableAssets === true;
    syncRenderCameraState();
    const camera = cameraMetadata();
    const objects = objectMetadata();
    const rig = window.SkeletonRig?.getPoseMetadata?.() || { active: false, bone_count: 0, bones: [] };
    const metadata = {
        schema: "poser3d-scene/v1",
        node_id: String(nodeId || ""),
        body: {
            variant: builtInCharacters()[0]?.bodyVariant || currentBodyKey,
            label: BODY_VARIANTS[builtInCharacters()[0]?.bodyVariant || currentBodyKey]?.label || currentBodyKey,
            character_count: builtInCharacters().length
        },
        render: {
            width: targetWidth,
            height: targetHeight,
            background_included: bgExportEnabled,
            depth_floor: typeof depthFloorEnabled === "boolean" ? depthFloorEnabled : true
        },
        camera,
        render_camera: renderCameraMetadata(),
        camera_views: window.Poser3DCameraViews?.getState?.() || null,
        lighting: {
            key_intensity: metadataNumber(dirLight.intensity, 3),
            ambient_intensity: metadataNumber(ambientLight.intensity, 3),
            key_direction: window.Poser3DLightingPresets?.getKeyDirection?.() || null,
            camera_relative: window.Poser3DLightingPresets?.cameraRelativeLighting?.(renderCamera) || null,
            studio_preset: window.Poser3DLightingPresets?.serialize?.() || null
        },
        materials: {
            mode: currentMaterialMode(),
            keep_original: keepOriginalMaterials,
            semantics: "original preserves imported skins/materials in editor and pose_image; clay is a reversible neutral display mode. Control passes are material-independent overrides either way."
        },
        lens: window.LensCamera?.getState?.() || {
            focal_length_mm: 50,
            fov: metadataNumber(camera.fov, 2),
            mode: "normal",
            postprocess_enabled: false
        },
        background: {
            present: Boolean(currentBgBase64),
            include_in_export: bgExportEnabled,
            opacity: metadataNumber(typeof bgOpacity === "number" ? bgOpacity : 1, 3),
            asset_id: currentBgAsset?.id || null,
            file_name: currentBgAsset?.file_name || null
        },
        scene_building: {
            plan_view: planViewEnabled,
            grid_snap: gridSnapEnabled,
            grid_step: PLAN_GRID_STEP
        },
        constraints: {
            schema: "poser3d-constraints/v1",
            constraints: serializedConstraints(),
            layout_aids_enabled: layoutAidsEnabled,
            diagnostics: refreshConstraintDiagnostics()
        },
        objects,
        active_object: activeItem ? {
            object_id: String(activeItem.id),
            name: activeItem.name,
            root_name: activeItem.root.name || activeItem.name,
            asset_id: activeItem.assetId || null,
            is_character: activeItem.isPoserCharacter === true,
            body_variant: activeItem.isPoserCharacter ? activeItem.bodyVariant : null,
            character_index: activeItem.isPoserCharacter ? activeItem.characterIndex : null
        } : null,
        rig,
        sequence_timeline: window.Poser3DSequenceTimeline?.serializeState?.() || null
    };
    if (includePortableAssets) metadata.assets = portableAssetsMetadata();
    const renderCamMeta = metadata.render_camera;
    const hintCamera = renderCamMeta?.locked && Number.isFinite(renderCamMeta.elevation)
        ? { ...camera, elevation: renderCamMeta.elevation }
        : camera;
    metadata.prompt_hint = buildPromptHint(hintCamera, objects, rig, metadata.lens, metadata.lighting);
    return metadata;
}

window.Poser3DSceneMetadata = { build: buildSceneMetadata };

// ============================================================
// WORKFLOW STATE RESTORE — rehydrate pose/camera/settings saved
// in the ComfyUI workflow by the host node widget.
// ============================================================
function arrayIsVector(value, length = 3) {
    return Array.isArray(value) && value.length >= length && value.slice(0, length).every(Number.isFinite);
}


function characterIndexFromState(objectState) {
    if (!objectState) return null;
    if (objectState.is_character && Number.isFinite(objectState.character_index)) {
        return Math.max(1, Math.min(MAX_BUILTIN_CHARACTERS, Math.round(objectState.character_index)));
    }
    if (objectState.is_character === false) return null;
    if (objectState.root_name === "BodyMannequin" || /mannequin/i.test(objectState.name || "")) return 1;
    return null;
}

function objectMatchesState(item, objectState) {
    if (!item || !objectState) return false;
    if (objectState.object_id && String(item.id) === String(objectState.object_id)) return true;
    if ((item.primitiveType || objectState.primitive_type) && objectState.object_id && String(item.id) !== String(objectState.object_id)) {
        return false;
    }
    if (objectState.object_id && objectState.catalog_asset_id) return false;
    const characterIndex = characterIndexFromState(objectState);
    if (characterIndex !== null || item.isPoserCharacter) {
        return item.isPoserCharacter === true && item.characterIndex === characterIndex;
    }
    if (objectState.catalog_asset_id) return item.catalogAssetId === objectState.catalog_asset_id;
    if (objectState.asset_id) return item.assetId === objectState.asset_id;
    return item.name === objectState.name ||
        item.root.name === objectState.root_name ||
        item.root.name === objectState.name;
}

function disposeMaterial(material) {
    Object.values(material).forEach((value) => {
        if (value?.isTexture) value.dispose();
    });
    material.dispose?.();
}

function disposeObject3D(root) {
    const materials = new Set();
    root.traverse((object) => {
        object.geometry?.dispose?.();
        materialList(object.material).forEach((material) => materials.add(material));
        materialList(object.userData?.poser3dOriginalMaterial).forEach((material) => materials.add(material));
    });
    materials.forEach((material) => {
        if (![...neutralClayMaterials.values()].includes(material)) disposeMaterial(material);
    });
}

function removeRegistryItem(item) {
    if (window.Poser3DAutoRigPreview?.active?.()?.item === item) {
        window.Poser3DAutoRigPreview.stop();
    }
    if (window.Poser3DFreeformRigEditor?.active?.()?.item === item) {
        window.Poser3DFreeformRigEditor.stop();
    }
    window.Poser3DAutoRigBinding?.cancel?.(item);
    scene.remove(item.root);
    disposeObject3D(item.root);
    const index = sceneRegistry.indexOf(item);
    if (index !== -1) sceneRegistry.splice(index, 1);
    if (activeItem === item) setActiveItem(null);
    if (bodyItem === item) bodyItem = builtInCharacters()[0] || null;
    if (item.assetId && !sceneRegistry.some((entry) => entry.assetId === item.assetId)) {
        retainOrphanedAsset(item.assetId);
    }
}

let workflowAssetRestoreGeneration = 0;

function invalidatePendingWorkflowAssetLoads() {
    workflowAssetRestoreGeneration += 1;
    pendingAssetLoads.clear();
}

window.Poser3DInvalidateAssetRestore = invalidatePendingWorkflowAssetLoads;

function ensureWorkflowAssets(sceneData) {
    const assets = sceneData.assets || {};
    let waiting = false;
    (sceneData.objects || []).forEach((objectState) => {
        const assetId = objectState.asset_id;
        if (!assetId) return;
        if (sceneRegistry.some((item) => item.assetId === assetId)) {
            clearAssetRestoreIssue(`missing-${assetId}`);
            return;
        }
        const asset = assets[assetId] || portableAssets.get(assetId);
        const objectName = objectState.name || asset?.file_name || asset?.name || assetId;
        const safeSourceUrl = (typeof isSafeLocalAssetUrl === "function" ? isSafeLocalAssetUrl(asset?.source_url) : (typeof asset?.source_url === "string" && asset.source_url.startsWith("/poser3d_assets/") && !asset.source_url.includes("..")))
            ? asset.source_url
            : "";
        if (!asset?.data_url && !safeSourceUrl) {
            waiting = true;
            const reason = objectState.asset_report?.portability_warning || asset?.omitted_reason || "the workflow does not contain embedded asset data for this object";
            warnAssetRestoreOnce(
                `missing-${assetId}`,
                `${objectName} cannot be restored: ${reason}`,
                { object_name: objectName, asset_id: assetId, reason }
            );
            return;
        }
        if (!asset.data_url && safeSourceUrl) {
            waiting = true;
            if (pendingAssetLoads.has(assetId)) return;
            const restoreGen = workflowAssetRestoreGeneration;
            pendingAssetLoads.add(assetId);
            const ext = modelExtension(asset.file_name || safeSourceUrl) || "glb";
            loadModelAsset(`${safeSourceUrl}?t=${Date.now()}`, ext, (loaded) => {
                if (restoreGen !== workflowAssetRestoreGeneration) {
                    disposeObject3D(loaded?.scene || loaded);
                    return;
                }
                pendingAssetLoads.delete(assetId);
                clearAssetRestoreIssue(`missing-${assetId}`);
                insertGLTFIntoScene(
                    loaded,
                    objectName,
                    true,
                    objectState.root_name || objectName,
                    assetId,
                    asset.file_name || null,
                    { restoreObjectId: objectState.object_id }
                );
            }, () => {
                if (restoreGen === workflowAssetRestoreGeneration) {
                    pendingAssetLoads.delete(assetId);
                }
                warnAssetRestoreOnce(
                    `missing-${assetId}`,
                    `${objectName} could not be reloaded from ${safeSourceUrl}`,
                    { object_name: objectName, asset_id: assetId, reason: "source-url-load-failed" }
                );
            });
            return;
        }
        clearAssetRestoreIssue(`missing-${assetId}`);
        const externalWarning = objectState.asset_report?.portability_warning || "";
        if ((objectState.asset_report?.external_dependency_count || 0) > 0 || /external \.gltf/i.test(externalWarning)) {
            warnAssetRestoreOnce(
                `external-${assetId}`,
                `${objectName} cannot be fully restored: ${externalWarning || "external asset dependencies are not embedded in the workflow"}`,
                { object_name: objectName, asset_id: assetId, reason: externalWarning }
            );
        }
        if (!pendingAssetLoads.has(assetId)) {
            const restoreGen = workflowAssetRestoreGeneration;
            pendingAssetLoads.add(assetId);
            portableAssets.set(assetId, { ...asset });
            loadModelAsset(asset.data_url, modelExtension(asset.file_name || asset.name), (loadedModel) => {
                if (restoreGen !== workflowAssetRestoreGeneration) {
                    disposeObject3D(loadedModel?.scene || loadedModel);
                    return;
                }
                pendingAssetLoads.delete(assetId);
                insertGLTFIntoScene(loadedModel, asset.name || objectState.name || "Model", false, asset.name || objectState.name || "Model", assetId, asset.file_name || null, { restoreObjectId: objectState.object_id });
            }, (error) => {
                if (restoreGen === workflowAssetRestoreGeneration) {
                    pendingAssetLoads.delete(assetId);
                }
                console.warn("3D Poser workflow model restore failed:", error);
            });
        }
        waiting = true;
    });
    return !waiting;
}

const pendingCatalogObjectLoads = new Set();

function ensureCatalogObjectsForScene(sceneData) {
    if (!window.Poser3DSceneObjects?.spawn) return true;
    const objectStates = Array.isArray(sceneData.objects) ? sceneData.objects : [];
    let waiting = false;
    objectStates.forEach((objectState) => {
        const catalogAssetId = String(objectState?.catalog_asset_id || "");
        if (!catalogAssetId) return;
        if (sceneRegistry.some((item) => objectMatchesState(item, objectState))) return;
        const loadKey = String(objectState.object_id || `${catalogAssetId}:${objectState.name || "object"}`);
        if (!pendingCatalogObjectLoads.has(loadKey)) {
            pendingCatalogObjectLoads.add(loadKey);
            window.Poser3DSceneObjects.spawn(catalogAssetId, {
                objectId: objectState.object_id,
                position: objectState.position,
                quaternion: objectState.quaternion,
                scale: objectState.scale,
                markDirty: false
            }).then((item) => {
                pendingCatalogObjectLoads.delete(loadKey);
                if (!item) {
                    warnAssetRestoreOnce(
                        `catalog-${loadKey}`,
                        `${objectState.name || catalogAssetId} cannot be restored because the bundled catalog asset failed to load`,
                        { object_name: objectState.name || catalogAssetId, catalog_asset_id: catalogAssetId }
                    );
                }
            });
        }
        waiting = true;
    });
    return !waiting;
}

function ensurePrimitivesForScene(sceneData) {
    const objectStates = Array.isArray(sceneData.objects) ? sceneData.objects : [];
    objectStates.forEach((objectState) => {
        const kind = String(objectState?.primitive_type || "").toLowerCase();
        if (!PRIMITIVE_TYPES.has(kind)) return;
        if (sceneRegistry.some((item) => objectMatchesState(item, objectState))) return;
        addPrimitive(kind, {
            objectId: objectState.object_id,
            position: objectState.position,
            markDirty: false,
            announce: false
        });
    });
}

function reconcileSceneObjects(sceneData) {
    const objectStates = Array.isArray(sceneData.objects) ? sceneData.objects : [];
    [...sceneRegistry].forEach((item) => {
        if (!objectStates.some((objectState) => objectMatchesState(item, objectState))) {
            removeRegistryItem(item);
        }
    });
    refreshSceneGraph();
}

function ensureCharactersForScene(sceneData) {
    const objectStates = Array.isArray(sceneData.objects) ? sceneData.objects : [];
    const characterEntries = [];
    const seenIndexes = new Set();
    objectStates.forEach((objectState) => {
        const characterIndex = characterIndexFromState(objectState);
        if (characterIndex === null || seenIndexes.has(characterIndex)) return;
        seenIndexes.add(characterIndex);
        characterEntries.push({ objectState, characterIndex });
    });

    setDesiredCharacterCount(characterEntries.length);
    if (!characterEntries.length) return bodyLoadsPending === 0;

    const fallbackVariant = BODY_VARIANTS[sceneData.body?.variant] ? sceneData.body.variant : currentBodyKey;
    let waiting = false;
    characterEntries.forEach(({ objectState, characterIndex }) => {
        const desiredBody = BODY_VARIANTS[objectState.body_variant] ? objectState.body_variant : fallbackVariant;
        const existing = builtInCharacters().find((item) => item.characterIndex === characterIndex);
        if (!existing) {
            loadBodyVariant(desiredBody, null, {
                characterIndex,
                resetCamera: false,
                countWhilePending: true
            });
            waiting = true;
            return;
        }
        if (existing.bodyVariant !== desiredBody) {
            replaceCharacterBody(existing, desiredBody, { resetCamera: false });
            waiting = true;
        }
    });

    return !waiting && bodyLoadsPending === 0;
}

function updateBackgroundControls(hasBackground) {
    if (btnBgRemove) btnBgRemove.style.display = hasBackground ? "" : "none";
    if (btnBgExportToggle) btnBgExportToggle.style.display = hasBackground ? "" : "none";
    if (bgOpacitySlider) bgOpacitySlider.style.display = hasBackground ? "" : "none";
    if (btnBgLoad) btnBgLoad.style.opacity = hasBackground ? "0.65" : "";
    if (btnFitBackgroundResolution) btnFitBackgroundResolution.disabled = !hasBackground;
}

let backgroundRestoreToken = 0;

function restoreBackgroundState(sceneData) {
    const background = sceneData.background;
    if (!background || background.present !== true) {
        if (currentBgBase64 || currentBgAsset) {
            backgroundRestoreToken += 1;
            restoredBackgroundKey = "";
            if (currentBgAsset?.id) retainOrphanedAsset(currentBgAsset.id);
            currentBgBase64 = "";
            currentBgAsset = null;
            currentBgImage = null;
            scene.background = SCENE_BG_SOLID;
            bgExportEnabled = false;
            if (btnBgExportToggle) btnBgExportToggle.classList.remove("bg-export-toggle--on");
            updateBackgroundControls(false);
        }
        return;
    }

    const desiredOpacity = Number.isFinite(Number(background.opacity))
        ? Math.max(0.1, Math.min(1.0, Number(background.opacity)))
        : 1.0;
    bgOpacity = desiredOpacity;
    if (bgOpacitySlider) bgOpacitySlider.value = String(Math.round(desiredOpacity * 100));

    const asset = (background.asset_id && (sceneData.assets?.[background.asset_id] || portableAssets.get(background.asset_id))) || null;
    if (!asset?.data_url) {
        const objectName = background.file_name || asset?.file_name || "Background image";
        const reason = asset?.omitted_reason || "the workflow does not contain embedded background image data";
        warnAssetRestoreOnce(
            `missing-bg-${background.asset_id || "background"}`,
            `${objectName} cannot be restored: ${reason}`,
            { object_name: objectName, asset_id: background.asset_id || "background", reason }
        );
        return;
    }

    const key = `${asset.id}:${asset.size}:${asset.data_url.length}`;
    if (restoredBackgroundKey !== key || currentBgBase64 !== asset.data_url) {
        const token = ++backgroundRestoreToken;
        if (currentBgAsset?.id && currentBgAsset.id !== asset.id) {
            retainOrphanedAsset(currentBgAsset.id);
        }
        restoredBackgroundKey = key;
        currentBgBase64 = asset.data_url;
        currentBgAsset = { ...asset };
        unretainOrphanedAsset(asset.id);
        portableAssets.set(asset.id, currentBgAsset);
        new THREE.TextureLoader().load(asset.data_url, (texture) => {
            if (token !== backgroundRestoreToken) {
                texture.dispose?.();
                return;
            }
            if (currentBgAsset) {
                currentBgAsset.width = currentBgAsset.width || texture.image?.naturalWidth || texture.image?.width || null;
                currentBgAsset.height = currentBgAsset.height || texture.image?.naturalHeight || texture.image?.height || null;
            }
            applyBackgroundTextureWithOpacity(texture.image || texture);
            markSceneDirty();
        }, undefined, (error) => {
            console.warn("3D Poser workflow background restore failed:", error);
        });
    } else if (currentBgImage) {
        applyBackgroundTextureWithOpacity(currentBgImage);
    }

    bgExportEnabled = background.include_in_export === true;
    if (btnBgExportToggle) {
        btnBgExportToggle.classList.toggle("bg-export-toggle--on", bgExportEnabled);
        btnBgExportToggle.title = bgExportEnabled ?
            "Background INCLUDED in export — click to disable" :
            "Include background in export for ComfyUI";
    }
    updateBackgroundControls(true);
}

function restoreSceneState(sceneData) {
    if (!sceneData || !["poser3d-scene/v1"].includes(sceneData.schema)) return true;
    window.Poser3DCancelPendingBodyPoses?.();
    window.Poser3DAnimation?.pauseAll?.();

    const render = sceneData.render || {};
    if (typeof render.depth_floor === "boolean") {
        depthFloorEnabled = render.depth_floor;
        if (depthFloorToggle) depthFloorToggle.checked = depthFloorEnabled;
    }
    if (resSelector && render.width && render.height) {
        ensureResolutionOption(Math.round(render.width), Math.round(render.height));
        updateResolution();
    }

    const light = sceneData.lighting || {};
    if (window.Poser3DCameraViews) {
        const cv = sceneData.camera_views && typeof sceneData.camera_views === "object"
            ? sceneData.camera_views
            : { orthographic: false, rollDeg: 0, locked: false };
        const curViews = window.Poser3DCameraViews.getState?.() || {};
        if (typeof cv.orthographic === "boolean" && cv.orthographic !== curViews.orthographic) {
            window.Poser3DCameraViews.setOrthographic?.(cv.orthographic, { markDirty: false });
        }
        if (Number.isFinite(Number(cv.rollDeg)) && Math.abs(Number(cv.rollDeg) - Number(curViews.rollDeg || 0)) > 1e-4) {
            window.Poser3DCameraViews.setRollDegrees?.(cv.rollDeg);
        }
        if (typeof cv.locked === "boolean" && cv.locked !== curViews.locked) {
            window.Poser3DCameraViews.setLocked?.(cv.locked);
        }
    }
    if (light.studio_preset && typeof light.studio_preset === "object") {
        window.Poser3DLightingPresets?.restore?.(light.studio_preset, { markDirty: false });
    } else {
        window.Poser3DLightingPresets?.resetToDefaults?.();
    }
    const restoredKeyPosition = Boolean(light.studio_preset?.lights?.key?.position);
    if (!restoredKeyPosition && light.key_direction && typeof light.key_direction === "object") {
        window.Poser3DLightingPresets?.setKeyDirection?.(light.key_direction.azimuth, light.key_direction.elevation, { markDirty: false });
    }
    if (Number.isFinite(light.key_intensity) && lightSlider) {
        lightSlider.value = light.key_intensity;
        dirLight.intensity = light.key_intensity;
        ambientLight.intensity = Number.isFinite(light.ambient_intensity) ? light.ambient_intensity : light.key_intensity * 0.5;
        if (lightValEl) lightValEl.innerText = Number(light.key_intensity).toFixed(1);
    }

    if (sceneData.materials && typeof sceneData.materials === "object") {
        const mode = sceneData.materials.mode || (sceneData.materials.keep_original === false ? "clay" : "original");
        setMaterialMode(mode, { silent: true });
    }

    if (sceneData.lens && window.LensCamera?.setState) {
        window.LensCamera.setState(sceneData.lens);
    }

    if (sceneData.render_camera && typeof sceneData.render_camera === "object") {
        const renderState = sceneData.render_camera;
        setRenderCameraLocked(renderState.locked === true, { markDirty: false, announce: false });
        if (arrayIsVector(renderState.position)) renderCamera.position.fromArray(renderState.position.slice(0, 3));
        if (Array.isArray(renderState.quaternion) && renderState.quaternion.length >= 4) renderCamera.quaternion.fromArray(renderState.quaternion.slice(0, 4));
        if (Number.isFinite(renderState.fov)) renderCamera.fov = renderState.fov;
        if (Number.isFinite(renderState.zoom) && renderState.zoom > 0) renderCamera.zoom = renderState.zoom;
        if (renderState.locked === true && Number.isFinite(renderState.ortho_half_height) && renderState.ortho_half_height > 0 && renderCamera.userData) {
            renderCamera.userData.poser3dLockedOrthoHalfHeight = renderState.ortho_half_height;
        }
        renderCamera.aspect = targetWidth / targetHeight;
        renderCamera.updateProjectionMatrix();
        renderCamera.updateMatrixWorld(true);
        syncRenderCameraState();
    } else {
        setRenderCameraLocked(false, { markDirty: false, announce: false });
    }

    restoreBackgroundState(sceneData);
    window.Poser3DAutoRigBinding?.prepareSceneRestore?.(sceneData);

    if (!ensureWorkflowAssets(sceneData)) return false;
    const catalogObjectsReady = ensureCatalogObjectsForScene(sceneData);
    ensurePrimitivesForScene(sceneData);
    reconcileSceneObjects(sceneData);
    if (!catalogObjectsReady) return false;
    if (!ensureCharactersForScene(sceneData)) return false;

    if (Array.isArray(sceneData.objects)) {
        let objectLockChanged = false;
        sceneData.objects.forEach((objectState) => {
            const item = sceneRegistry.find((entry) => objectMatchesState(entry, objectState));
            if (!item) return;
            adoptObjectId(item, objectState.object_id);
            const wasLocked = item.locked === true;
            item.semanticTag = cleanObjectText(objectState.semantic_tag, 80);
            item.role = cleanObjectText(objectState.role, 80);
            item.description = cleanObjectText(objectState.description, 240);
            item.locked = objectState.locked === true;
            if (typeof objectState.primitive_type === "string" && PRIMITIVE_TYPES.has(objectState.primitive_type)) item.primitiveType = objectState.primitive_type;
            if (typeof objectState.catalog_asset_id === "string" && objectState.catalog_asset_id) item.catalogAssetId = objectState.catalog_asset_id;
            if (typeof objectState.catalog_kind === "string" && objectState.catalog_kind) item.catalogKind = objectState.catalog_kind;
            objectLockChanged = objectLockChanged || wasLocked !== item.locked;
            if (arrayIsVector(objectState.position)) item.root.position.fromArray(objectState.position.slice(0, 3));
            if (arrayIsVector(objectState.quaternion, 4)) item.root.quaternion.fromArray(objectState.quaternion.slice(0, 4));
            if (arrayIsVector(objectState.scale)) item.root.scale.fromArray(objectState.scale.slice(0, 3));
            if (typeof objectState.pose_label === "string" || objectState.pose_label === null) item.poseLabel = objectState.pose_label || null;
            if (typeof objectState.visible === "boolean") item.root.visible = objectState.visible;
            item.boneMap = normalizeBoneMapValue(objectState.bone_map);
            let morphWeightsRestored = false;
            if (Array.isArray(objectState.morph_target_mesh_weights) && objectState.morph_target_mesh_weights.length) {
                morphWeightsRestored = window.Poser3DMorphTargets?.applyExact?.(item, objectState.morph_target_mesh_weights, { markDirty: false }) === true;
            }
            if (!morphWeightsRestored && "morph_target_weights" in objectState && objectState.morph_target_weights && typeof objectState.morph_target_weights === "object") {
                morphWeightsRestored = window.Poser3DMorphTargets?.apply?.(item, objectState.morph_target_weights, { markDirty: false }) === true;
            }
            if (!morphWeightsRestored) {
                window.Poser3DMorphTargets?.reset?.(item, { markDirty: false });
            }
            if (objectState.auto_rig && typeof objectState.auto_rig === "object") {
                window.Poser3DAutoRigBinding?.restore?.(item, objectState.auto_rig);
            } else if (item.autoRig) {
                window.Poser3DAutoRigBinding?.unbind?.(item);
            }
            refreshItemAssetReport(item);
            if (objectState.proportions && typeof objectState.proportions === "object") {
                item.proportions = window.Poser3DProportions?.normalize?.(objectState.proportions) || objectState.proportions;
                window.Poser3DProportions?.apply?.(item, objectState.proportions, {
                    force: true,
                    replace: true,
                    markDirty: false,
                    rootScaleIncludesHeight: true,
                    groundFeet: false
                });
            } else {
                item.proportions = null;
                item.proportionPositionBase = null;
                item.proportionScaleBase = null;
            }
            if (Array.isArray(objectState.bone_pose)) {
                applyBonePose(item.root, objectState.bone_pose);
                item.root.traverse((obj) => {
                    if (obj.isSkinnedMesh && obj.skeleton) obj.skeleton.update();
                });
            }
            if (objectState.animation_state && typeof objectState.animation_state === "object") {
                window.Poser3DAnimation?.restoreItemState?.(item, objectState.animation_state, { markDirty: false });
            }
            if (objectState.proportions && typeof objectState.proportions === "object") {
                if (objectState.proportion_position_base && typeof objectState.proportion_position_base === "object") {
                    item.proportionPositionBase = objectState.proportion_position_base;
                }
                if (objectState.proportion_scale_base && typeof objectState.proportion_scale_base === "object") {
                    item.proportionScaleBase = objectState.proportion_scale_base;
                }
            }
        });
        if (objectLockChanged) window.dispatchEvent(new CustomEvent("poser3d:object-lock-changed"));
    }

    if (sceneData.active_object) {
        const activeState = sceneData.active_object;
        const item = sceneRegistry.find((entry) => objectMatchesState(entry, activeState));
        if (item) setActiveItem(item);
    }
    window.Poser3DMorphTargets?.refresh?.(activeItem);
    window.Poser3DProportions?.refresh?.(activeItem);

    const activeHasBones = Boolean(activeItem?.root) && (() => {
        let found = false;
        activeItem.root.traverse((obj) => { if (obj.isBone) found = true; });
        return found;
    })();
    const rig = sceneData.rig || {};
    const rigNeeded = activeHasBones && rig.active && Array.isArray(rig.bones) && rig.bones.length > 0;
    if (rigNeeded) {
        const applied = window.SkeletonRig?.applyPoseMetadata?.(rig);
        if (!applied) return false;
    }

    const building = sceneData.scene_building || {};
    if (typeof building.grid_snap === "boolean") {
        gridSnapEnabled = building.grid_snap;
        if (gridSnapToggle) gridSnapToggle.checked = gridSnapEnabled;
    }
    if (building.plan_view === true || planViewEnabled) {
        setPlanViewEnabled(building.plan_view === true, { announce: false, markDirty: false });
    }

    const cameraState = sceneData.camera || {};
    if (arrayIsVector(cameraState.position)) camera.position.fromArray(cameraState.position.slice(0, 3));
    if (arrayIsVector(cameraState.target)) controls.target.fromArray(cameraState.target.slice(0, 3));

    const constraintState = sceneData.constraints || {};
    window.Poser3DConstraints?.resetCache?.();
    sceneConstraints = Array.isArray(constraintState.constraints)
        ? constraintState.constraints.map((entry) => ({ ...entry, residual: 0 }))
        : [];
    setLayoutAidsVisible(constraintState.layout_aids_enabled === true, { markDirty: false });
    applySceneConstraints();

    if (sceneData.sequence_timeline && window.Poser3DSequenceTimeline?.restoreState) {
        window.Poser3DSequenceTimeline.restoreState(sceneData.sequence_timeline);
    }

    sceneRegistry.forEach((entry) => entry.root.updateMatrixWorld(true));
    updateFacingControls();
    updateChildSizeControls();
    if (typeof flushCameraDamping === "function") flushCameraDamping();
    else controls.update();
    syncRenderCameraState();
    window.SkeletonRig?.updateFrame?.();
    window.SkeletonRig?.refreshControlPanel?.();
    return true;
}

let workflowRestoreInProgress = false;
let activeRestoreTimer = null;
let activeReconcileTimer = null;
window.Poser3DIsRestoring = function () {
    return workflowRestoreInProgress || window.Poser3DHistory?.debugInfo?.().applying === true;
};

function beginSceneRestore(sceneData, options = {}) {
    invalidatePendingWorkflowAssetLoads();
    if (activeRestoreTimer) {
        clearInterval(activeRestoreTimer);
        activeRestoreTimer = null;
    }
    if (activeReconcileTimer) {
        clearTimeout(activeReconcileTimer);
        activeReconcileTimer = null;
    }
    const shouldMarkDirty = options.markDirty !== false;
    workflowRestoreInProgress = true;
    const finishRestore = (ok) => {
        workflowRestoreInProgress = false;
        try {
            window.parent?.postMessage?.({ type: "poser3d:restore_complete", ok: Boolean(ok) }, "*");
        } catch { /* standalone tab */ }
        if (ok && shouldMarkDirty) markSceneDirty();
    };
    let attempts = 0;
    const tryRestore = () => {
        attempts += 1;
        let done = false;
        try {
            done = restoreSceneState(sceneData);
        } catch (err) {
            console.warn("3D Poser scene restore failed:", err);
        }
        if (done) {
            clearInterval(activeRestoreTimer);
            activeRestoreTimer = null;
            // Initial fallback model loads can finish just after the first
            // successful pass; reconcile once more before settling.
            activeReconcileTimer = setTimeout(() => {
                activeReconcileTimer = null;
                try {
                    restoreSceneState(sceneData);
                } catch (err) { console.warn("3D Poser final scene reconcile failed:", err); }
                finishRestore(true);
            }, 600);
            if (shouldMarkDirty) markSceneDirty();
            showStatus("Workflow pose restored.");
        } else if (attempts >= 30) {
            clearInterval(activeRestoreTimer);
            activeRestoreTimer = null;
            invalidatePendingWorkflowAssetLoads();
            finishRestore(false);
            console.warn("3D Poser scene restore timed out waiting for the model/rig.");
        }
    };
    activeRestoreTimer = setInterval(tryRestore, 400);
    setTimeout(tryRestore, 100);
}

window.addEventListener("message", (event) => {
    if (event.data?.type === "poser3d:restore_scene" && event.data.scene) {
        beginSceneRestore(event.data.scene);
    }
});

try {
    window.parent?.postMessage?.({ type: "poser3d:request_stored_scene" }, "*");
} catch { /* standalone tab */ }

