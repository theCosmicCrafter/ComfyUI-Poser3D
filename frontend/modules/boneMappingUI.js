// ============================================================
// INTERACTIVE BONE-MAPPING UI — canonical joint assignment modal
// ============================================================
(function () {
    "use strict";

    const CANONICAL_JOINTS = [
        { key: "hips", label: "Hips" },
        { key: "neck", label: "Neck" },
        { key: "head", label: "Head" },
        { key: "left_shoulder", label: "Left shoulder" },
        { key: "left_elbow", label: "Left elbow" },
        { key: "left_wrist", label: "Left wrist" },
        { key: "right_shoulder", label: "Right shoulder" },
        { key: "right_elbow", label: "Right elbow" },
        { key: "right_wrist", label: "Right wrist" },
        { key: "left_hip", label: "Left hip" },
        { key: "left_knee", label: "Left knee" },
        { key: "left_ankle", label: "Left ankle" },
        { key: "right_hip", label: "Right hip" },
        { key: "right_knee", label: "Right knee" },
        { key: "right_ankle", label: "Right ankle" }
    ];

    const openBtn = document.getElementById("btn-open-bone-map");
    const modal = document.getElementById("bone-map-modal");
    const titleEl = document.getElementById("bone-map-title");
    const statusBadgeEl = document.getElementById("bone-map-status");
    const summaryEl = document.getElementById("bone-map-summary");
    const lockNoticeEl = document.getElementById("bone-map-lock-notice");
    const rowsEl = document.getElementById("bone-map-rows");
    const applyBtn = document.getElementById("btn-bone-map-apply");
    const resetBtn = document.getElementById("btn-bone-map-reset");
    const closeBtn = document.getElementById("btn-bone-map-close");

    function activeTarget() {
        return typeof activeItem !== "undefined" ? activeItem : null;
    }

    function collectSortedBoneNames(root) {
        const names = [];
        const seen = new Set();
        root?.traverse?.((child) => {
            if (!child.isBone || !child.name) return;
            if (!seen.has(child.name)) {
                seen.add(child.name);
                names.push(child.name);
            }
        });
        return names.sort((a, b) => a.localeCompare(b));
    }

    function itemKeypointStatus(item) {
        if (!item?.root) return "none";
        if (item.assetReport?.keypoint_status) return item.assetReport.keypoint_status;
        const inspected = window.Poser3DControlPasses?.inspectRig?.(item.root, item.boneMap || {});
        return inspected?.keypoint_status || "none";
    }

    function refreshButton() {
        if (!openBtn) return;
        const item = activeTarget();
        const boneCount = item?.root && typeof countBonesInObject === "function"
            ? countBonesInObject(item.root)
            : 0;
        if (!item || boneCount <= 0) {
            openBtn.hidden = true;
            openBtn.classList.remove("bone-map-open-btn--warn");
            return;
        }
        openBtn.hidden = false;
        const status = itemKeypointStatus(item);
        const needsAttention = status === "partial" || status === "none";
        openBtn.classList.toggle("bone-map-open-btn--warn", needsAttention);
        openBtn.textContent = needsAttention ? `Map bones (${status})…` : "Map bones…";
    }

    function renderModal(item) {
        if (!modal || !rowsEl || !item) return;
        if (typeof refreshItemAssetReport === "function") refreshItemAssetReport(item);
        const status = itemKeypointStatus(item);
        const missing = Array.isArray(item.assetReport?.missing_joints) ? item.assetReport.missing_joints : [];
        const boneNames = collectSortedBoneNames(item.root);
        const currentMap = window.Poser3DBoneMapping?.get?.(item) || {};
        const locked = Boolean(item.locked);

        if (titleEl) titleEl.textContent = `Bone mapping — ${item.name}`;
        if (statusBadgeEl) {
            statusBadgeEl.textContent = status;
            statusBadgeEl.dataset.status = status;
        }
        if (summaryEl) {
            summaryEl.textContent = missing.length
                ? `Missing auto-detected joints: ${missing.join(", ")}`
                : "All core OpenPose joints detected.";
        }
        if (lockNoticeEl) lockNoticeEl.hidden = !locked;
        if (applyBtn) applyBtn.disabled = locked;
        if (resetBtn) resetBtn.disabled = locked;

        rowsEl.replaceChildren();
        CANONICAL_JOINTS.forEach((joint) => {
            const row = document.createElement("div");
            row.className = "bone-map-row";

            const label = document.createElement("label");
            label.className = "bone-map-label";
            label.textContent = joint.label;
            const selectId = `bone-map-select-${joint.key}`;
            label.setAttribute("for", selectId);

            const select = document.createElement("select");
            select.id = selectId;
            select.className = "bone-map-select";
            select.dataset.canonical = joint.key;
            select.disabled = locked;

            const autoOpt = document.createElement("option");
            autoOpt.value = "";
            autoOpt.textContent = "Auto-detect";
            select.appendChild(autoOpt);

            boneNames.forEach((name) => {
                const option = document.createElement("option");
                option.value = name;
                option.textContent = name;
                select.appendChild(option);
            });
            if (currentMap[joint.key]) {
                if (!boneNames.includes(currentMap[joint.key])) {
                    const customOpt = document.createElement("option");
                    customOpt.value = currentMap[joint.key];
                    customOpt.textContent = `${currentMap[joint.key]} (missing)`;
                    select.appendChild(customOpt);
                }
                select.value = currentMap[joint.key];
            } else {
                select.value = "";
            }

            row.appendChild(label);
            row.appendChild(select);
            rowsEl.appendChild(row);
        });
    }

    function open() {
        const item = activeTarget();
        if (!item?.root || !modal) return false;
        renderModal(item);
        modal.classList.add("active");
        modal.setAttribute("aria-hidden", "false");
        return true;
    }

    function close() {
        if (!modal) return;
        modal.classList.remove("active");
        modal.setAttribute("aria-hidden", "true");
    }

    function isOpen() {
        return Boolean(modal?.classList.contains("active"));
    }

    if (openBtn) openBtn.addEventListener("click", open);
    if (closeBtn) closeBtn.addEventListener("click", close);
    if (modal) {
        modal.addEventListener("click", (event) => {
            if (event.target === modal) close();
        });
    }
    if (applyBtn) {
        applyBtn.addEventListener("click", () => {
            const item = activeTarget();
            if (!item || item.locked || !rowsEl) return;
            const nextMap = {};
            rowsEl.querySelectorAll("select[data-canonical]").forEach((select) => {
                const key = select.dataset.canonical;
                const value = String(select.value || "").trim();
                if (key && value) nextMap[key] = value;
            });
            window.Poser3DBoneMapping?.set?.(item, nextMap);
            refreshButton();
            renderModal(item);
            if (typeof showStatus === "function") showStatus(`Updated bone mapping for ${item.name}`);
        });
    }
    if (resetBtn) {
        resetBtn.addEventListener("click", () => {
            const item = activeTarget();
            if (!item || item.locked) return;
            window.Poser3DBoneMapping?.clear?.(item);
            refreshButton();
            renderModal(item);
            if (typeof showStatus === "function") showStatus(`Reset bone mapping for ${item.name}`);
        });
    }

    window.addEventListener("poser3d:active-item-changed", () => {
        refreshButton();
        if (isOpen()) {
            const item = activeTarget();
            if (item?.root) renderModal(item);
            else close();
        }
    });
    window.addEventListener("poser3d:object-lock-changed", () => {
        if (isOpen()) {
            const item = activeTarget();
            if (item?.root) renderModal(item);
        }
    });

    window.Poser3DBoneMappingUI = {
        open,
        close,
        isOpen,
        refreshButton
    };
})();
