// Skin-weight surface picking for rigged characters.
// Adapted from seypose for Poser3D's vendored Three.js r128 runtime.
(function () {
    const _vA = new THREE.Vector3();
    const _vB = new THREE.Vector3();
    const _vC = new THREE.Vector3();
    const _localPoint = new THREE.Vector3();
    const _inverseMatrix = new THREE.Matrix4();
    const _bary = new THREE.Vector3();
    const _morph = new THREE.Vector3();
    const _uv = new THREE.Vector2();
    const alphaTextureCache = new WeakMap();

    function slotForBone(humanoidRig, bone) {
        if (!humanoidRig || !bone) return null;
        const mapping = humanoidRig.boneToSlot;
        if (!mapping) return null;
        if (mapping instanceof Map) return mapping.get(bone) || mapping.get(bone.name) || null;
        return mapping[bone.name] || null;
    }

    function boneNameOf(boneOrName) {
        return typeof boneOrName === "string" ? boneOrName : boneOrName?.name || "";
    }

    function isTwistOrHelperBone(boneOrName, humanoidRig) {
        const boneName = boneNameOf(boneOrName);
        if (/twist|roll|helper|dummy|nub|control|ctrl|ik_|_ik/i.test(boneName)) return true;
        const slot = typeof boneOrName === "string" ? null : slotForBone(humanoidRig, boneOrName);
        if (slot && /_end$/i.test(slot)) return true;
        if (!slot && /_end$|end$/i.test(boneName)) return true;
        return false;
    }

    function mapBoneToHumanoidSlotBone(rawBone, humanoidRig) {
        let cursor = rawBone;
        while (cursor) {
            if (cursor.isBone) {
                const slot = slotForBone(humanoidRig, cursor);
                if (slot && !isTwistOrHelperBone(cursor, humanoidRig)) {
                    return { bone: humanoidRig?.getBone?.(slot) || cursor, slot };
                }
                if (!isTwistOrHelperBone(cursor, humanoidRig) && cursor === rawBone) {
                    return { bone: cursor, slot: null };
                }
            }
            cursor = cursor.parent;
        }
        return { bone: rawBone, slot: slotForBone(humanoidRig, rawBone) };
    }

    function attributeComponent(attribute, index, component) {
        return component === 0 ? attribute.getX(index)
            : component === 1 ? attribute.getY(index)
                : component === 2 ? attribute.getZ(index)
                    : attribute.getW(index);
    }

    function normalizedIntegerScale(array) {
        if (array instanceof Uint8Array) return 1 / 255;
        if (array instanceof Uint16Array) return 1 / 65535;
        if (array instanceof Int8Array) return 1 / 127;
        if (array instanceof Int16Array) return 1 / 32767;
        return null;
    }

    function denormalizeSkinWeights(mesh) {
        const skinWeight = mesh.geometry?.getAttribute?.("skinWeight");
        if (!skinWeight || !skinWeight.normalized) return;
        const scale = normalizedIntegerScale(skinWeight.array);
        if (!scale) return;

        const values = new Float32Array(skinWeight.count * skinWeight.itemSize);
        for (let index = 0; index < skinWeight.count; index += 1) {
            for (let component = 0; component < skinWeight.itemSize; component += 1) {
                values[index * skinWeight.itemSize + component] =
                    Math.max(0, attributeComponent(skinWeight, index, component)) * scale;
            }
        }
        mesh.geometry.setAttribute("skinWeight", new THREE.BufferAttribute(values, skinWeight.itemSize));
    }

    function visibleInHierarchy(object) {
        let cursor = object;
        while (cursor) {
            if (cursor.visible === false) return false;
            cursor = cursor.parent;
        }
        return true;
    }

    function wrappedTextureCoordinate(value, wrapping) {
        if (wrapping === THREE.RepeatWrapping) return value - Math.floor(value);
        if (wrapping === THREE.MirroredRepeatWrapping) {
            const wrapped = Math.abs(value) % 2;
            return wrapped > 1 ? 2 - wrapped : wrapped;
        }
        return Math.min(1, Math.max(0, value));
    }

    function textureSampleState(texture) {
        const image = texture?.image;
        const width = image?.width || image?.videoWidth || 0;
        const height = image?.height || image?.videoHeight || 0;
        if (!image || !width || !height || typeof document === "undefined") return null;

        const cached = alphaTextureCache.get(texture);
        if (cached && cached.image === image && cached.version === texture.version) return cached;

        const state = { image, version: texture.version, width, height, context: null };
        try {
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const context = canvas.getContext("2d", { willReadFrequently: true });
            context.drawImage(image, 0, 0);
            context.getImageData(0, 0, 1, 1);
            state.context = context;
        } catch (error) {
            state.context = null;
        }
        alphaTextureCache.set(texture, state);
        return state;
    }

    function wrappedTexelIndex(value, size, wrapping) {
        if (wrapping === THREE.RepeatWrapping) return ((value % size) + size) % size;
        if (wrapping === THREE.MirroredRepeatWrapping) {
            const period = size * 2;
            const wrapped = ((value % period) + period) % period;
            return wrapped >= size ? period - wrapped - 1 : wrapped;
        }
        return Math.min(size - 1, Math.max(0, value));
    }

    function sampleTexel(state, x, y, channel) {
        return state.context.getImageData(x, y, 1, 1).data[channel] / 255;
    }

    function sampleTextureChannel(texture, uv, channel) {
        const state = textureSampleState(texture);
        if (!state?.context) return 1;
        _uv.copy(uv);
        if (texture.matrix) _uv.applyMatrix3(texture.matrix);
        const u = wrappedTextureCoordinate(_uv.x, texture.wrapS);
        const v = wrappedTextureCoordinate(_uv.y, texture.wrapT);
        const sampledV = texture.flipY === false ? v : 1 - v;
        const x = u * state.width - 0.5;
        const y = sampledV * state.height - 0.5;
        const usesNearest = texture.magFilter === THREE.NearestFilter && texture.minFilter === THREE.NearestFilter;

        if (usesNearest) {
            const nearestX = wrappedTexelIndex(Math.floor(x + 0.5), state.width, texture.wrapS);
            const nearestY = wrappedTexelIndex(Math.floor(y + 0.5), state.height, texture.wrapT);
            return sampleTexel(state, nearestX, nearestY, channel);
        }

        const x0 = Math.floor(x);
        const y0 = Math.floor(y);
        const x1 = x0 + 1;
        const y1 = y0 + 1;
        const xFraction = x - x0;
        const yFraction = y - y0;
        const x0Wrapped = wrappedTexelIndex(x0, state.width, texture.wrapS);
        const x1Wrapped = wrappedTexelIndex(x1, state.width, texture.wrapS);
        const y0Wrapped = wrappedTexelIndex(y0, state.height, texture.wrapT);
        const y1Wrapped = wrappedTexelIndex(y1, state.height, texture.wrapT);
        const top = sampleTexel(state, x0Wrapped, y0Wrapped, channel) * (1 - xFraction) +
            sampleTexel(state, x1Wrapped, y0Wrapped, channel) * xFraction;
        const bottom = sampleTexel(state, x0Wrapped, y1Wrapped, channel) * (1 - xFraction) +
            sampleTexel(state, x1Wrapped, y1Wrapped, channel) * xFraction;
        return top * (1 - yFraction) + bottom * yFraction;
    }

    function materialAlphaAtHit(material, hit) {
        let alpha = material.opacity ?? 1;
        if (!hit.uv) return alpha;
        if (material.map?.isTexture) alpha *= sampleTextureChannel(material.map, hit.uv, 3);
        if (material.alphaMap?.isTexture) alpha *= sampleTextureChannel(material.alphaMap, hit.uv, 1);
        return alpha;
    }

    function hitIsEffectivelyInvisible(mesh, hit) {
        if (!visibleInHierarchy(mesh)) return true;
        const material = materialForHit(mesh, hit);
        if (!material) return false;
        if (material.transparent && material.opacity <= 0.01) return true;
        return material.alphaTest > 0 && materialAlphaAtHit(material, hit) < material.alphaTest;
    }

    function materialForHit(mesh, hit) {
        if (!Array.isArray(mesh.material)) return mesh.material;
        return mesh.material[hit.face?.materialIndex || 0] || mesh.material[0];
    }

    function vertexPositionForRaycast(mesh, index, out, material) {
        const geometry = mesh.geometry;
        const position = geometry.getAttribute("position");
        out.fromBufferAttribute(position, index);

        const morphs = geometry.morphAttributes?.position;
        const influences = mesh.morphTargetInfluences;
        if (material?.morphTargets && morphs && influences) {
            const base = out.clone();
            for (let morphIndex = 0; morphIndex < morphs.length; morphIndex += 1) {
                const influence = influences[morphIndex];
                if (!influence) continue;
                _morph.fromBufferAttribute(morphs[morphIndex], index);
                if (geometry.morphTargetsRelative) out.addScaledVector(_morph, influence);
                else out.addScaledVector(_morph.sub(base), influence);
            }
        }

        if (mesh.isSkinnedMesh && mesh.skeleton && material?.skinning) mesh.boneTransform(index, out);
        return out;
    }

    function computeHitBarycoord(mesh, hit) {
        if (!hit.face) return null;
        const material = materialForHit(mesh, hit);
        vertexPositionForRaycast(mesh, hit.face.a, _vA, material);
        vertexPositionForRaycast(mesh, hit.face.b, _vB, material);
        vertexPositionForRaycast(mesh, hit.face.c, _vC, material);
        _inverseMatrix.copy(mesh.matrixWorld).invert();
        _localPoint.copy(hit.point).applyMatrix4(_inverseMatrix);
        THREE.Triangle.getBarycoord(_localPoint, _vA, _vB, _vC, _bary);
        if (![ _bary.x, _bary.y, _bary.z ].every(Number.isFinite) || _bary.x + _bary.y + _bary.z <= 1e-6) {
            _bary.set(1 / 3, 1 / 3, 1 / 3);
        }
        return _bary;
    }

    function resolveBoneForMeshHit(hit, target) {
        const mesh = hit.object;
        const humanoidRig = target.humanoidRig;
        if (!humanoidRig) return null;

        if (mesh.isSkinnedMesh && mesh.skeleton && hit.face) {
            const skinIndex = mesh.geometry.getAttribute("skinIndex");
            const skinWeight = mesh.geometry.getAttribute("skinWeight");
            if (skinIndex && skinWeight) {
                const bary = computeHitBarycoord(mesh, hit);
                const weightsPerBone = new Map();
                const vertices = [
                    [hit.face.a, bary.x],
                    [hit.face.b, bary.y],
                    [hit.face.c, bary.z]
                ];
                const componentCount = Math.min(skinIndex.itemSize, skinWeight.itemSize, 4);
                vertices.forEach(([vertexIndex, baryWeight]) => {
                    if (baryWeight <= 0) return;
                    for (let component = 0; component < componentCount; component += 1) {
                        const boneIndex = component === 0 ? skinIndex.getX(vertexIndex)
                            : component === 1 ? skinIndex.getY(vertexIndex)
                                : component === 2 ? skinIndex.getZ(vertexIndex)
                                    : skinIndex.getW(vertexIndex);
                        const weight = component === 0 ? skinWeight.getX(vertexIndex)
                            : component === 1 ? skinWeight.getY(vertexIndex)
                                : component === 2 ? skinWeight.getZ(vertexIndex)
                                    : skinWeight.getW(vertexIndex);
                        if (weight > 0 && boneIndex >= 0 && boneIndex < mesh.skeleton.bones.length) {
                            weightsPerBone.set(boneIndex, (weightsPerBone.get(boneIndex) || 0) + weight * baryWeight);
                        }
                    }
                });

                const ranked = [...weightsPerBone.entries()].sort((a, b) => b[1] - a[1]);
                for (const [boneIndex, weight] of ranked) {
                    const rawBone = mesh.skeleton.bones[boneIndex];
                    if (!rawBone || isTwistOrHelperBone(rawBone, humanoidRig)) continue;
                    const mapped = mapBoneToHumanoidSlotBone(rawBone, humanoidRig);
                    return {
                        bone: mapped.bone,
                        slot: mapped.slot,
                        weight,
                        hitPoint: hit.point.clone(),
                        target,
                        distance: hit.distance
                    };
                }

                if (ranked.length) {
                    const [boneIndex, weight] = ranked[0];
                    const rawBone = mesh.skeleton.bones[boneIndex];
                    if (rawBone) {
                        const mapped = mapBoneToHumanoidSlotBone(rawBone, humanoidRig);
                        return {
                            bone: mapped.bone,
                            slot: mapped.slot,
                            weight,
                            hitPoint: hit.point.clone(),
                            target,
                            distance: hit.distance
                        };
                    }
                }
            }
        }

        let ancestor = mesh.parent;
        while (ancestor) {
            if (ancestor.isBone) {
                const mapped = mapBoneToHumanoidSlotBone(ancestor, humanoidRig);
                return {
                    bone: mapped.bone,
                    slot: mapped.slot,
                    weight: 1,
                    hitPoint: hit.point.clone(),
                    target,
                    distance: hit.distance
                };
            }
            ancestor = ancestor.parent;
        }

        let bestBone = null;
        let bestDistance = Infinity;
        Object.values(humanoidRig.slots || {}).forEach((bone) => {
            bone.getWorldPosition(_vA);
            const distance = _vA.distanceToSquared(hit.point);
            if (distance < bestDistance) {
                bestDistance = distance;
                bestBone = bone;
            }
        });
        if (!bestBone) return null;
        return {
            bone: bestBone,
            slot: slotForBone(humanoidRig, bestBone),
            weight: 1,
            hitPoint: hit.point.clone(),
            target,
            distance: hit.distance
        };
    }

    function collectMeshes(root) {
        const meshes = [];
        root?.traverse?.((child) => {
            if (child.isMesh) meshes.push(child);
        });
        return meshes;
    }

    function normalizeTargets(targets) {
        return (targets || []).map((target, index) => {
            const root = target.root || target.item?.root || null;
            const item = target.item || target;
            return {
                id: target.id || item?.id || `target-${index}`,
                item,
                root,
                humanoidRig: target.humanoidRig || item?.humanoidRig || null,
                meshes: target.meshes || collectMeshes(root)
            };
        }).filter((target) => target.root && target.humanoidRig && target.meshes.length);
    }

    function withExpandedSkinnedBounds(meshes, callback) {
        const states = [];
        meshes.forEach((mesh) => {
            if (!mesh.isSkinnedMesh || !mesh.geometry) return;
            denormalizeSkinWeights(mesh);
            mesh.skeleton?.update?.();
            states.push({
                geometry: mesh.geometry,
                boundingBox: mesh.geometry.boundingBox,
                boundingSphere: mesh.geometry.boundingSphere
            });
            mesh.geometry.boundingBox = null;
            mesh.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e8);
        });
        try {
            return callback();
        } finally {
            states.forEach((state) => {
                state.geometry.boundingBox = state.boundingBox;
                state.geometry.boundingSphere = state.boundingSphere;
            });
        }
    }

    function pickAllBonesBySkinWeights(raycaster, targetsInput) {
        const targets = normalizeTargets(targetsInput);
        const meshToTarget = new Map();
        const meshes = [];
        targets.forEach((target) => {
            target.meshes.forEach((mesh) => {
                meshToTarget.set(mesh, target);
                meshes.push(mesh);
            });
        });
        if (!meshes.length) return [];

        const hits = withExpandedSkinnedBounds(meshes, () => raycaster.intersectObjects(meshes, false));
        const results = [];
        const seenBones = new Set();
        hits.forEach((hit) => {
            const mesh = hit.object;
            if (hitIsEffectivelyInvisible(mesh, hit)) return;
            const target = meshToTarget.get(mesh);
            if (!target) return;
            const resolved = resolveBoneForMeshHit(hit, target);
            if (!resolved?.bone) return;
            const key = `${target.id}:${resolved.bone.uuid}`;
            if (seenBones.has(key)) return;
            seenBones.add(key);
            results.push(resolved);
        });
        return results;
    }

    function pickBoneBySkinWeights(raycaster, targets) {
        return pickAllBonesBySkinWeights(raycaster, targets)[0] || null;
    }

    window.Poser3DSkinSelection = {
        isTwistOrHelperBone,
        mapBoneToHumanoidSlotBone,
        collectMeshes,
        pickAllBonesBySkinWeights,
        pickBoneBySkinWeights
    };
}());
