// ============================================================
// AUTO-RIG IMPORT ANALYSIS — read-only mesh and rig diagnostics
// ============================================================
(function () {
    "use strict";

    const COMPONENT_VERTEX_LIMIT = 150000;
    const SAMPLE_PER_MESH = 3000;
    const PROFILE_BINS = 20;

    function clamp01(value) {
        return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
    }

    function round(value, digits = 4) {
        if (!Number.isFinite(value)) return null;
        const scale = 10 ** digits;
        return Math.round(value * scale) / scale;
    }

    function geometryTriangleCount(geometry) {
        if (!geometry) return 0;
        if (geometry.index?.count) return Math.floor(geometry.index.count / 3);
        const position = geometry.getAttribute?.("position");
        return position ? Math.floor(position.count / 3) : 0;
    }

    function createUnionFind(size) {
        const parent = new Array(size);
        const rank = new Uint8Array(size);
        for (let index = 0; index < size; index += 1) parent[index] = index;
        function find(value) {
            let current = value;
            while (parent[current] !== current) {
                parent[current] = parent[parent[current]];
                current = parent[current];
            }
            return current;
        }
        function union(a, b) {
            let ra = find(a);
            let rb = find(b);
            if (ra === rb) return;
            if (rank[ra] < rank[rb]) {
                const tmp = ra;
                ra = rb;
                rb = tmp;
            }
            parent[rb] = ra;
            if (rank[ra] === rank[rb]) rank[ra] += 1;
        }
        return { find, union };
    }

    function componentCountForGeometry(geometry, maxDimension) {
        const position = geometry?.getAttribute?.("position");
        if (!position || !position.count) return { count: 0, exact: true };
        if (position.count > COMPONENT_VERTEX_LIMIT) return { count: null, exact: false };

        const count = position.count;
        const unionFind = createUnionFind(count);
        const referenced = new Uint8Array(count);
        const index = geometry.index;
        const tolerance = Math.max(1e-7, maxDimension * 1e-6);
        const representatives = new Array(count);

        const byKey = new Map();
        for (let vertex = 0; vertex < count; vertex += 1) {
            const key = [
                Math.round(position.getX(vertex) / tolerance),
                Math.round(position.getY(vertex) / tolerance),
                Math.round(position.getZ(vertex) / tolerance)
            ].join(",");
            const existing = byKey.get(key);
            representatives[vertex] = existing === undefined ? vertex : existing;
            if (existing === undefined) byKey.set(key, vertex);
        }

        const triangleCount = geometryTriangleCount(geometry);
        for (let triangle = 0; triangle < triangleCount; triangle += 1) {
            const base = triangle * 3;
            if (index && base + 2 >= index.count) break;
            if (!index && base + 2 >= count) break;
            const rawA = index ? index.getX(base) : base;
            const rawB = index ? index.getX(base + 1) : base + 1;
            const rawC = index ? index.getX(base + 2) : base + 2;
            if (rawA >= count || rawB >= count || rawC >= count) continue;
            const a = representatives[rawA];
            const b = representatives[rawB];
            const c = representatives[rawC];
            if (a >= count || b >= count || c >= count) continue;
            referenced[a] = 1;
            referenced[b] = 1;
            referenced[c] = 1;
            unionFind.union(a, b);
            unionFind.union(b, c);
        }

        const roots = new Set();
        for (let vertex = 0; vertex < count; vertex += 1) {
            const representative = representatives[vertex];
            if (referenced[representative]) roots.add(unionFind.find(representative));
        }
        if (!roots.size && count) return { count: 1, exact: true };
        return { count: roots.size, exact: true };
    }

    function profileWidths(points, bounds) {
        const bins = Array.from({ length: PROFILE_BINS }, () => ({
            count: 0,
            minX: Infinity,
            maxX: -Infinity,
            minZ: Infinity,
            maxZ: -Infinity
        }));
        const height = Math.max(1e-8, bounds.maxY - bounds.minY);
        points.forEach((point) => {
            const normalizedY = clamp01((point.y - bounds.minY) / height);
            const bin = bins[Math.min(PROFILE_BINS - 1, Math.floor(normalizedY * PROFILE_BINS))];
            bin.count += 1;
            bin.minX = Math.min(bin.minX, point.x);
            bin.maxX = Math.max(bin.maxX, point.x);
            bin.minZ = Math.min(bin.minZ, point.z);
            bin.maxZ = Math.max(bin.maxZ, point.z);
        });
        return bins.map((bin) => ({
            count: bin.count,
            width: bin.count ? bin.maxX - bin.minX : 0,
            depth: bin.count ? bin.maxZ - bin.minZ : 0
        }));
    }

    function maxProfileWidth(profile, fromNormalized, toNormalized) {
        const from = Math.max(0, Math.floor(fromNormalized * PROFILE_BINS));
        const to = Math.min(PROFILE_BINS - 1, Math.ceil(toNormalized * PROFILE_BINS) - 1);
        let width = 0;
        for (let index = from; index <= to; index += 1) width = Math.max(width, profile[index]?.width || 0);
        return width;
    }

    function radialCrossSectionScore(points, bounds) {
        const height = Math.max(1e-8, bounds.maxY - bounds.minY);
        const bins = Array.from({ length: PROFILE_BINS }, () => ({ count: 0, x: 0, z: 0, xx: 0, zz: 0, xz: 0 }));
        points.forEach((point) => {
            const normalizedY = clamp01((point.y - bounds.minY) / height);
            const bin = bins[Math.min(PROFILE_BINS - 1, Math.floor(normalizedY * PROFILE_BINS))];
            bin.count += 1;
            bin.x += point.x;
            bin.z += point.z;
            bin.xx += point.x * point.x;
            bin.zz += point.z * point.z;
            bin.xz += point.x * point.z;
        });
        let total = 0;
        let weight = 0;
        bins.forEach((bin) => {
            if (bin.count < 8) return;
            const meanX = bin.x / bin.count;
            const meanZ = bin.z / bin.count;
            const varianceX = Math.max(0, bin.xx / bin.count - meanX * meanX);
            const varianceZ = Math.max(0, bin.zz / bin.count - meanZ * meanZ);
            const covariance = bin.xz / bin.count - meanX * meanZ;
            const average = (varianceX + varianceZ) * 0.5;
            const spread = Math.sqrt(Math.max(0, ((varianceX - varianceZ) * 0.5) ** 2 + covariance * covariance));
            const major = Math.max(1e-10, average + spread);
            const minor = Math.max(0, average - spread);
            total += clamp01(minor / major) * bin.count;
            weight += bin.count;
        });
        return weight ? clamp01(total / weight) : 0;
    }

    function coreVerticalRatio(profile, height) {
        const widths = profile
            .filter((bin) => bin.count >= 3)
            .map((bin) => Math.max(bin.width, bin.depth))
            .sort((a, b) => a - b);
        if (!widths.length) return 0;
        const medianWidth = widths[Math.floor(widths.length / 2)];
        return height / Math.max(1e-8, medianWidth);
    }

    function upperBodyCenterScore(points, bounds) {
        const height = Math.max(1e-8, bounds.maxY - bounds.minY);
        const width = Math.max(1e-8, bounds.maxX - bounds.minX);
        const centerX = (bounds.minX + bounds.maxX) * 0.5;
        let total = 0;
        let central = 0;
        points.forEach((point) => {
            const normalizedY = (point.y - bounds.minY) / height;
            if (normalizedY < 0.72 || normalizedY >= 0.86) return;
            total += 1;
            if (Math.abs(point.x - centerX) / width < 0.15) central += 1;
        });
        if (total < 20) return 0;
        return clamp01(central / total);
    }

    function lowerBodyGapScore(points, bounds) {
        const height = Math.max(1e-8, bounds.maxY - bounds.minY);
        const width = Math.max(1e-8, bounds.maxX - bounds.minX);
        const centerX = (bounds.minX + bounds.maxX) * 0.5;
        const bins = new Array(24).fill(0);
        let total = 0;
        points.forEach((point) => {
            const normalizedY = (point.y - bounds.minY) / height;
            if (normalizedY < 0.08 || normalizedY > 0.45) return;
            const normalizedX = (point.x - centerX) / width + 0.5;
            if (normalizedX < 0 || normalizedX >= 1) return;
            bins[Math.min(23, Math.floor(normalizedX * 24))] += 1;
            total += 1;
        });
        if (total < 20) return 0;
        const sideMass = (from, to) => {
            let sum = 0;
            for (let index = from; index <= to; index += 1) sum += bins[index];
            return sum / total;
        };
        const leftMass = sideMass(4, 9);
        const rightMass = sideMass(14, 19);
        const centerMass = sideMass(10, 13);
        const sideBalance = Math.min(leftMass, rightMass) / Math.max(0.001, Math.max(leftMass, rightMass));
        const separation = clamp01((0.34 - centerMass) / 0.30);
        return clamp01(sideBalance * 0.55 + separation * 0.45);
    }

    function floorContactScore(points, bounds) {
        const height = Math.max(1e-8, bounds.maxY - bounds.minY);
        let count = 0;
        let minX = Infinity;
        let maxX = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        points.forEach((point) => {
            if ((point.y - bounds.minY) / height > 0.04) return;
            count += 1;
            minX = Math.min(minX, point.x);
            maxX = Math.max(maxX, point.x);
            minZ = Math.min(minZ, point.z);
            maxZ = Math.max(maxZ, point.z);
        });
        if (!count) return 0;
        const width = Math.max(1e-8, bounds.maxX - bounds.minX);
        const depth = Math.max(1e-8, bounds.maxZ - bounds.minZ);
        const spread = clamp01(((maxX - minX) / width + (maxZ - minZ) / depth) * 0.5 / 0.35);
        const countScore = clamp01(count / 24);
        return clamp01(spread * 0.65 + countScore * 0.35);
    }

    function symmetryScore(points, bounds) {
        const maxDimension = Math.max(
            bounds.maxX - bounds.minX,
            bounds.maxY - bounds.minY,
            bounds.maxZ - bounds.minZ,
            1e-8
        );
        const tolerance = maxDimension * 0.025;
        const centerX = (bounds.minX + bounds.maxX) * 0.5;
        const grid = new Map();
        const cellSize = Math.max(tolerance, 1e-8);
        function keyFor(x, y, z) {
            return `${Math.floor(x / cellSize)},${Math.floor(y / cellSize)},${Math.floor(z / cellSize)}`;
        }
        points.forEach((point) => {
            const key = keyFor(point.x, point.y, point.z);
            if (!grid.has(key)) grid.set(key, []);
            grid.get(key).push(point);
        });

        let candidates = 0;
        let matched = 0;
        points.forEach((point) => {
            const distanceFromPlane = Math.abs(point.x - centerX);
            if (distanceFromPlane < tolerance) return;
            candidates += 1;
            const mirrorX = centerX - (point.x - centerX);
            const cellX = Math.floor(mirrorX / cellSize);
            const cellY = Math.floor(point.y / cellSize);
            const cellZ = Math.floor(point.z / cellSize);
            let found = false;
            for (let dx = -1; dx <= 1 && !found; dx += 1) {
                for (let dy = -1; dy <= 1 && !found; dy += 1) {
                    for (let dz = -1; dz <= 1 && !found; dz += 1) {
                        const near = grid.get(`${cellX + dx},${cellY + dy},${cellZ + dz}`) || [];
                        for (let index = 0; index < near.length; index += 1) {
                            const other = near[index];
                            const distanceSq = (other.x - mirrorX) ** 2 + (other.y - point.y) ** 2 + (other.z - point.z) ** 2;
                            if (distanceSq <= tolerance * tolerance) {
                                found = true;
                                break;
                            }
                        }
                    }
                }
            }
            if (found) matched += 1;
        });
        return candidates ? clamp01(matched / candidates) : 0;
    }

    function rotatedYawPoints(points, angle, centerX, centerZ) {
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        return points.map((point) => {
            const dx = point.x - centerX;
            const dz = point.z - centerZ;
            return {
                x: centerX + cos * dx - sin * dz,
                y: point.y,
                z: centerZ + sin * dx + cos * dz
            };
        });
    }

    function boundsForPoints(points, fallbackBounds) {
        if (!points.length) return { ...fallbackBounds };
        const bounds = {
            minX: Infinity,
            maxX: -Infinity,
            minY: Infinity,
            maxY: -Infinity,
            minZ: Infinity,
            maxZ: -Infinity
        };
        points.forEach((point) => {
            bounds.minX = Math.min(bounds.minX, point.x);
            bounds.maxX = Math.max(bounds.maxX, point.x);
            bounds.minY = Math.min(bounds.minY, point.y);
            bounds.maxY = Math.max(bounds.maxY, point.y);
            bounds.minZ = Math.min(bounds.minZ, point.z);
            bounds.maxZ = Math.max(bounds.maxZ, point.z);
        });
        return bounds;
    }

    function yawNormalizedFrame(points, fallbackBounds) {
        if (points.length < 20) {
            return { points, bounds: { ...fallbackBounds }, angle: 0, symmetry: 0 };
        }
        let meanX = 0;
        let meanZ = 0;
        points.forEach((point) => {
            meanX += point.x;
            meanZ += point.z;
        });
        meanX /= points.length;
        meanZ /= points.length;
        let varianceX = 0;
        let varianceZ = 0;
        let covariance = 0;
        points.forEach((point) => {
            const dx = point.x - meanX;
            const dz = point.z - meanZ;
            varianceX += dx * dx;
            varianceZ += dz * dz;
            covariance += dx * dz;
        });
        varianceX /= points.length;
        varianceZ /= points.length;
        covariance /= points.length;
        const average = (varianceX + varianceZ) * 0.5;
        const spread = Math.sqrt(Math.max(0, ((varianceX - varianceZ) * 0.5) ** 2 + covariance * covariance));
        if (average <= 1e-10 || spread / average < 0.02) {
            const bounds = boundsForPoints(points, fallbackBounds);
            return { points, bounds, angle: 0, symmetry: symmetryScore(points, bounds) };
        }

        const majorAxisAngle = 0.5 * Math.atan2(2 * covariance, varianceX - varianceZ);
        let best = null;
        [-majorAxisAngle, -majorAxisAngle + Math.PI / 2].forEach((angle) => {
            const rotated = rotatedYawPoints(points, angle, meanX, meanZ);
            const bounds = boundsForPoints(rotated, fallbackBounds);
            const symmetry = symmetryScore(rotated, bounds);
            if (!best || symmetry > best.symmetry + 1e-6) {
                best = { points: rotated, bounds, angle, symmetry };
            }
        });
        return best;
    }

    function collectGeometry(root) {
        const meshes = [];
        const bones = [];
        let skinnedMeshCount = 0;
        root.updateMatrixWorld(true);
        root.traverse((object) => {
            if (object.userData?.poser3dEnvironment) return;
            if (object.isBone) bones.push(object);
            if (!object.isMesh) return;
            meshes.push(object);
            if (object.isSkinnedMesh) skinnedMeshCount += 1;
        });

        const rootInverse = new THREE.Matrix4().copy(root.matrixWorld).invert();
        const vertex = new THREE.Vector3();
        const samplePoints = [];
        const bounds = {
            minX: Infinity,
            maxX: -Infinity,
            minY: Infinity,
            maxY: -Infinity,
            minZ: Infinity,
            maxZ: -Infinity
        };
        let vertexCount = 0;
        let triangleCount = 0;
        let componentCount = 0;
        let componentCountExact = true;
        let sampledVertexCount = 0;

        meshes.forEach((mesh) => {
            const geometry = mesh.geometry;
            const position = geometry?.getAttribute?.("position");
            if (!position) return;
            vertexCount += position.count;
            triangleCount += geometryTriangleCount(geometry);
            const localMatrix = new THREE.Matrix4().multiplyMatrices(rootInverse, mesh.matrixWorld);

            let meshMaxDimension = 0;
            const meshMin = new THREE.Vector3(Infinity, Infinity, Infinity);
            const meshMax = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
            for (let index = 0; index < position.count; index += 1) {
                vertex.fromBufferAttribute(position, index).applyMatrix4(localMatrix);
                bounds.minX = Math.min(bounds.minX, vertex.x);
                bounds.maxX = Math.max(bounds.maxX, vertex.x);
                bounds.minY = Math.min(bounds.minY, vertex.y);
                bounds.maxY = Math.max(bounds.maxY, vertex.y);
                bounds.minZ = Math.min(bounds.minZ, vertex.z);
                bounds.maxZ = Math.max(bounds.maxZ, vertex.z);
                meshMin.min(vertex);
                meshMax.max(vertex);
            }
            meshMaxDimension = Math.max(meshMax.x - meshMin.x, meshMax.y - meshMin.y, meshMax.z - meshMin.z);
            const components = componentCountForGeometry(geometry, meshMaxDimension);
            if (!components.exact) componentCountExact = false;
            else componentCount += components.count;

            const stride = Math.max(1, Math.ceil(position.count / SAMPLE_PER_MESH));
            for (let index = 0; index < position.count; index += stride) {
                vertex.fromBufferAttribute(position, index).applyMatrix4(localMatrix);
                samplePoints.push(vertex.clone());
                sampledVertexCount += 1;
            }
        });

        if (!vertexCount) {
            bounds.minX = bounds.maxX = bounds.minY = bounds.maxY = bounds.minZ = bounds.maxZ = 0;
        }

        return {
            meshes,
            bones,
            skinnedMeshCount,
            vertexCount,
            triangleCount,
            componentCount: componentCountExact ? componentCount : null,
            componentCountExact,
            sampledVertexCount,
            samplePoints,
            bounds
        };
    }

    function scoreHumanoid(metrics) {
        const frame = yawNormalizedFrame(metrics.samplePoints, metrics.bounds);
        const scoringBounds = frame.bounds;
        const scoringPoints = frame.points;
        const width = Math.max(1e-8, scoringBounds.maxX - scoringBounds.minX);
        const height = Math.max(1e-8, scoringBounds.maxY - scoringBounds.minY);
        const depth = Math.max(1e-8, scoringBounds.maxZ - scoringBounds.minZ);
        const horizontal = Math.max(width, depth);
        const verticalRatio = height / horizontal;
        const scaleScore = height >= 0.7 && height <= 2.8 ? 1 : (height >= 0.25 && height <= 4.5 ? 0.45 : 0.1);
        const profile = profileWidths(scoringPoints, scoringBounds);
        const uprightCoreRatio = coreVerticalRatio(profile, height);
        const ratioScore = clamp01((uprightCoreRatio - 1.1) / 1.3);
        const orientationScore = clamp01((uprightCoreRatio - 1.1) / 1.1);
        const symmetry = frame.symmetry;
        const floorScore = floorContactScore(scoringPoints, scoringBounds);
        const maxWidth = Math.max(1e-8, width);
        const headWidth = maxProfileWidth(profile, 0.84, 1.0);
        const shoulderWidth = maxProfileWidth(profile, 0.56, 0.82);
        const headNarrowing = clamp01((0.82 - headWidth / maxWidth) / 0.48);
        const upperBodyWidth = clamp01((shoulderWidth / maxWidth - 0.35) / 0.40);
        const legGap = lowerBodyGapScore(scoringPoints, scoringBounds);
        const upperBodyCenter = upperBodyCenterScore(scoringPoints, scoringBounds);
        const radialCrossSection = radialCrossSectionScore(scoringPoints, scoringBounds);
        const confidence = clamp01(
            ratioScore * 0.22 +
            symmetry * 0.18 +
            headNarrowing * 0.13 +
            upperBodyWidth * 0.12 +
            legGap * 0.20 +
            floorScore * 0.07 +
            scaleScore * 0.08
        );
        return {
            verticalRatio,
            ratioScore,
            scaleScore,
            orientationScore,
            symmetry,
            floorScore,
            headNarrowing,
            upperBodyWidth,
            legGap,
            upperBodyCenter,
            radialCrossSection,
            uprightCoreRatio,
            yawNormalizationDegrees: frame.angle * 180 / Math.PI,
            confidence
        };
    }

    function classify(metrics, rigValidation = null, options = {}) {
        const width = metrics.bounds.maxX - metrics.bounds.minX;
        const height = metrics.bounds.maxY - metrics.bounds.minY;
        const depth = metrics.bounds.maxZ - metrics.bounds.minZ;
        const scores = scoreHumanoid(metrics);
        const reasons = [];
        const warnings = [];
        let rigState = "unrigged_unknown";

        if (!metrics.vertexCount || !metrics.meshes.length) {
            rigState = "unsupported";
            reasons.push("No measurable mesh geometry was found.");
        } else if (metrics.bones.length && metrics.skinnedMeshCount) {
            const complete = rigValidation && rigValidation.missingRequiredBones?.length === 0;
            rigState = complete ? "pre_skinned" : "partially_mapped";
            reasons.push(complete
                ? "The asset already contains a skinned skeleton with the required canonical body slots."
                : "The asset is skinned, but some required canonical body slots are not mapped yet.");
        } else if (metrics.bones.length) {
            rigState = "unsupported";
            reasons.push("The asset contains bones but no skinned mesh binding; bone mapping cannot repair missing skin weights.");
        } else {
            const knownStaticProp = ["scene_object", "furniture", "prop", "primitive"].includes(String(options.objectKind || ""));
            reasons.push(`Humanoid shape confidence is ${Math.round(scores.confidence * 100)}%.`);
            reasons.push(`Left/right symmetry score is ${Math.round(scores.symmetry * 100)}%.`);
            reasons.push(`Height-to-width ratio is ${round(scores.verticalRatio, 2)}.`);
            if (scores.legGap >= 0.45) reasons.push("The lower body shows separated left/right leg masses.");
            const radiallySymmetricProp = scores.radialCrossSection >= 0.82 && scores.verticalRatio < 4;
            const strongHumanoidEvidence = scores.confidence >= 0.75;
            const borderlineHumanoidEvidence = scores.confidence >= 0.70 && scores.radialCrossSection < 0.45;
            const centralBodyEvidence = scores.upperBodyCenter >= 0.35;
            const lowDetailMesh = metrics.vertexCount < 1000;
            const lowDetailShapeEvidence = scores.verticalRatio >= 1.65 || scores.symmetry >= 0.50;
            if (knownStaticProp) {
                rigState = "static_prop";
                reasons.push("The object comes from the scene-object catalog or is explicitly marked as a prop, so object transforms and attachments are the right controls.");
            } else if (radiallySymmetricProp) {
                rigState = "static_prop";
                reasons.push("Most horizontal cross-sections are nearly circular, which indicates a radially symmetric prop rather than a humanoid with separated left/right limbs.");
            } else if ((strongHumanoidEvidence || borderlineHumanoidEvidence) && scores.orientationScore >= 0.50 && centralBodyEvidence && (!lowDetailMesh || lowDetailShapeEvidence)) {
                rigState = "unrigged_humanoid_candidate";
                reasons.push("The mesh is a candidate for the planned humanoid skeleton-estimation pass.");
            } else {
                const simpleProp = scores.legGap < 0.18 && scores.symmetry >= 0.35 && height / Math.max(width, depth, 1e-8) < 1.65;
                rigState = simpleProp ? "static_prop" : "unrigged_unknown";
                reasons.push(simpleProp
                    ? "The mesh looks more like a simple object or prop than a full humanoid body."
                    : "The mesh does not provide enough humanoid shape evidence for automatic rigging.");
            }
        }

        if (metrics.vertexCount > 500000) warnings.push("Very dense mesh: future auto-rig weight generation will require confirmation or a proxy.");
        else if (metrics.vertexCount > 100000) warnings.push("Dense mesh: future auto-rig weight generation will run in a worker and may take several seconds.");
        if (!metrics.componentCountExact) warnings.push("Connected-component counting was skipped because the mesh exceeds the diagnostic vertex budget.");

        return {
            rig_state: rigState,
            classification_reasons: reasons,
            warnings,
            humanoid_confidence: round(scores.confidence, 4),
            symmetry_score: round(scores.symmetry, 4),
            floor_contact_confidence: round(scores.floorScore, 4),
            scale_confidence: round(scores.scaleScore, 4),
            orientation_confidence: round(scores.orientationScore, 4),
            radial_cross_section_score: round(scores.radialCrossSection, 4),
            core_vertical_ratio: round(scores.uprightCoreRatio, 4),
            lower_body_separation_score: round(scores.legGap, 4),
            upper_body_center_score: round(scores.upperBodyCenter, 4),
            yaw_normalization_degrees: round(scores.yawNormalizationDegrees, 2),
            vertical_ratio: round(scores.verticalRatio, 4),
            height: round(height, 5),
            width: round(width, 5),
            depth: round(depth, 5)
        };
    }

    function inspect(root, options = {}) {
        if (!root?.traverse) return null;
        const metrics = collectGeometry(root);
        let rigValidation = null;
        if (metrics.bones.length && window.Poser3DHumanoidRig?.validateRigBones) {
            rigValidation = window.Poser3DHumanoidRig.validateRigBones(metrics.bones, options.boneMap || null);
        }
        const classification = classify(metrics, rigValidation, options);
        const vertexCount = metrics.vertexCount;
        const performanceClass = vertexCount > 500000 ? "very_large" : vertexCount > 100000 ? "large" : vertexCount > 25000 ? "medium" : "small";
        return {
            schema: "poser3d-autorig-analysis/v1",
            mesh_count: metrics.meshes.length,
            skinned_mesh_count: metrics.skinnedMeshCount,
            bone_count: metrics.bones.length,
            vertex_count: vertexCount,
            triangle_count: metrics.triangleCount,
            sampled_vertex_count: metrics.sampledVertexCount,
            connected_component_count: metrics.componentCount,
            connected_component_count_exact: metrics.componentCountExact,
            bounds: {
                min_x: round(metrics.bounds.minX, 5),
                max_x: round(metrics.bounds.maxX, 5),
                min_y: round(metrics.bounds.minY, 5),
                max_y: round(metrics.bounds.maxY, 5),
                min_z: round(metrics.bounds.minZ, 5),
                max_z: round(metrics.bounds.maxZ, 5)
            },
            canonical_status: rigValidation?.status || null,
            rig_family: rigValidation?.rigFamily || null,
            rig_family_joint_count: rigValidation?.rigFamilyJointCount || 0,
            rig_family_extra_bone_count: rigValidation?.rigFamilyExtraBoneCount || 0,
            canonical_matched_count: rigValidation?.matchedCount || 0,
            canonical_missing_required: rigValidation?.missingRequiredBones?.slice() || [],
            performance_class: performanceClass,
            ...classification
        };
    }

    window.Poser3DAutoRigAnalysis = {
        inspect
    };
})();
