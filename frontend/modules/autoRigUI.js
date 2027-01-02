// ============================================================
// AUTO-RIG READINESS UI — read-only diagnostics entry point
// ============================================================
(function () {
    "use strict";

    const openBtn = document.getElementById("btn-open-autorig");
    let modal = null;
    let titleEl = null;
    let statusBadgeEl = null;
    let summaryEl = null;
    let metricsEl = null;
    let reasonsEl = null;
    let warningsEl = null;
    let lockNoticeEl = null;
    let estimateBtn = null;
    let adjustBtn = null;
    let freeformBtn = null;
    let inspectionEl = null;
    let inspectBoneSelect = null;
    let inspectModeSelect = null;
    let inspectBendBtn = null;

    function activeTarget() {
        return typeof activeItem !== "undefined" ? activeItem : null;
    }

    function ensureModal() {
        if (modal) return;
        modal = document.createElement("div");
        modal.id = "autorig-modal";
        modal.className = "quickstart-overlay";
        modal.setAttribute("aria-hidden", "true");
        modal.innerHTML = `
            <div class="quickstart-card autorig-card" role="dialog" aria-modal="true" aria-labelledby="autorig-title">
                <button id="btn-autorig-close" class="quickstart-close" type="button" aria-label="Close auto-rig diagnostics">×</button>
                <div class="autorig-header">
                    <h2 id="autorig-title">Auto-rig readiness</h2>
                    <span id="autorig-status" class="autorig-badge">unknown</span>
                </div>
                <p id="autorig-summary" class="autorig-summary"></p>
                <p id="autorig-lock-notice" class="autorig-lock-notice" hidden>This object is locked. Diagnostics are read-only.</p>
                <div id="autorig-metrics" class="autorig-metrics"></div>
                <div class="autorig-section-label">Classification reasons</div>
                <ul id="autorig-reasons" class="autorig-list"></ul>
                <div class="autorig-section-label">Warnings</div>
                <ul id="autorig-warnings" class="autorig-list"></ul>
                <div class="autorig-actions">
                    <button id="btn-autorig-estimate" type="button" class="dock-btn dock-btn--accent">Estimate skeleton preview</button>
                    <button id="btn-autorig-adjust" type="button" class="dock-btn">Adjust bind joints</button>
                    <button id="btn-autorig-freeform" type="button" class="dock-btn">Create custom chain rig</button>
                </div>
                <div id="autorig-inspection" class="autorig-inspection" hidden>
                    <div class="autorig-section-label">Weight inspection</div>
                    <div class="autorig-inspection-grid">
                        <label>Bone <select id="autorig-inspect-bone"></select></label>
                        <label>View <select id="autorig-inspect-mode">
                            <option value="heatmap">Bone heatmap</option>
                            <option value="influences">Influence count</option>
                            <option value="unweighted">Unweighted vertices</option>
                        </select></label>
                        <button id="btn-autorig-inspect-bend" type="button" class="dock-btn">Preview bend</button>
                        <button id="btn-autorig-inspect-off" type="button" class="dock-btn">Inspection off</button>
                    </div>
                </div>
                <p class="autorig-next-step">Preview correction is mesh-safe. Generate creates a reversible skinned rig with validation and workflow persistence.</p>
            </div>`;
        document.body.appendChild(modal);
        titleEl = document.getElementById("autorig-title");
        statusBadgeEl = document.getElementById("autorig-status");
        summaryEl = document.getElementById("autorig-summary");
        metricsEl = document.getElementById("autorig-metrics");
        reasonsEl = document.getElementById("autorig-reasons");
        warningsEl = document.getElementById("autorig-warnings");
        lockNoticeEl = document.getElementById("autorig-lock-notice");
        estimateBtn = document.getElementById("btn-autorig-estimate");
        adjustBtn = document.getElementById("btn-autorig-adjust");
        freeformBtn = document.getElementById("btn-autorig-freeform");
        inspectionEl = document.getElementById("autorig-inspection");
        inspectBoneSelect = document.getElementById("autorig-inspect-bone");
        inspectModeSelect = document.getElementById("autorig-inspect-mode");
        inspectBendBtn = document.getElementById("btn-autorig-inspect-bend");
        inspectBoneSelect?.addEventListener("change", () => {
            const item = activeTarget();
            if (!item?.autoRig) return;
            const inspection = window.Poser3DAutoRigInspect;
            if (inspection?.active?.()?.item !== item) inspection?.enable?.(item, inspectModeSelect?.value || "heatmap", inspectBoneSelect.value);
            else inspection?.setBone?.(inspectBoneSelect.value);
            if (inspectModeSelect && inspection?.active?.()?.mode) inspectModeSelect.value = inspection.active().mode;
            inspectionEnabled();
        });
        inspectModeSelect?.addEventListener("change", () => {
            const item = activeTarget();
            if (!item?.autoRig) return;
            const inspection = window.Poser3DAutoRigInspect;
            if (inspection?.active?.()?.item !== item) inspection?.enable?.(item, inspectModeSelect.value, inspectBoneSelect?.value);
            else inspection?.setMode?.(inspectModeSelect.value);
            inspectionEnabled();
        });
        inspectBendBtn?.addEventListener("click", () => {
            const item = activeTarget();
            if (!item?.autoRig) return;
            const inspection = window.Poser3DAutoRigInspect;
            if (inspection?.active?.()?.item !== item) inspection?.enable?.(item, inspectModeSelect?.value || "heatmap", inspectBoneSelect?.value);
            const state = inspection?.toggleBend?.();
            if (state) inspectionEnabled();
            if (inspectBendBtn) inspectBendBtn.textContent = state === "bent" ? "Restore rest pose" : "Preview bend";
        });
        document.getElementById("btn-autorig-inspect-off")?.addEventListener("click", () => {
            window.Poser3DAutoRigInspect?.disable?.();
            setInspectionPresentation(false);
            if (inspectBendBtn) inspectBendBtn.textContent = "Preview bend";
        });
        adjustBtn?.addEventListener("click", () => {
            const item = activeTarget();
            const payload = item?.autoRig;
            if (!payload?.skeleton) return;
            const preview = window.Poser3DAutoRigPreview?.startFromState?.(item, {
                ...payload.skeleton,
                normalization: payload.orientation?.normalization || null,
                finger_status: payload.finger_status || null,
                rig_type: payload.rig_type || "humanoid",
                template_id: payload.template_id || null,
                corrective_profile: payload.corrective_profile || null
            });
            if (preview) close();
            else if (typeof showStatus === "function") showStatus("Could not edit the generated bind skeleton", "error");
        });
        freeformBtn?.addEventListener("click", () => {
            const item = activeTarget();
            const editor = window.Poser3DFreeformRigEditor?.start?.(item);
            if (editor) close();
            else if (typeof showStatus === "function") showStatus("Could not start custom chain rigging for this mesh", "error");
        });
        estimateBtn?.addEventListener("click", () => {
            const item = activeTarget();
            const preview = window.Poser3DAutoRigPreview?.start?.(item);
            if (preview) close();
            else if (typeof showStatus === "function") showStatus("Could not estimate a skeleton for this mesh", "error");
        });
        document.getElementById("btn-autorig-close")?.addEventListener("click", close);
        modal.addEventListener("click", (event) => {
            if (event.target === modal) close();
        });
    }

    function setInspectionPresentation(active) {
        if (!modal) return;
        modal.classList.toggle("inspection-active", active === true);
        modal.querySelector(".quickstart-card")?.setAttribute("aria-modal", active === true ? "false" : "true");
    }

    function inspectionEnabled() {
        setInspectionPresentation(true);
    }

    function analysisFor(item) {
        return item?.assetReport?.autorig_analysis || null;
    }

    function shouldShowButton(item) {
        const report = item?.assetReport;
        if (!item?.root || !report) return false;
        if (item.autoRig) return true;
        if (item.catalogAssetId || item.catalogKind || item.primitiveType) return false;
        if (!report.mesh_count && !report.vertex_count) return false;
        return ["unrigged_humanoid_candidate", "unrigged_unknown", "static_prop"].includes(report.rig_state);
    }

    function stateSummary(state, item) {
        if (item?.autoRig) {
            const validation = item.autoRig.validation;
            const custom = item.autoRig.rig_type === "nonhumanoid";
            const prefix = custom ?
                "This asset has a generated custom chain rig. Its NR bones intentionally stay outside the canonical humanoid rig." :
                "This asset has a generated Poser3D auto-rig.";
            return validation?.passed ?
                `${prefix} Validation passed and the rig is saved with the workflow.` :
                `${prefix} Review the validation warnings below.`;
        }
        if (state === "unrigged_humanoid_candidate") {
            return "This unrigged mesh has enough humanoid shape evidence for the planned skeleton-estimation workflow.";
        }
        if (state === "partially_mapped") {
            return "This asset already has skinning, but the canonical rig is incomplete. Use bone mapping before considering re-rigging.";
        }
        if (state === "static_prop") {
            return "This mesh looks like a static prop. Props normally use object transforms, attachments, and constraints; create a custom chain rig only if articulation is intentional.";
        }
        if (state === "unsupported") {
            return "This asset does not currently have the mesh/skin structure required for automatic rigging.";
        }
        return "This mesh is unrigged, but the geometry does not yet provide enough evidence for automatic humanoid rigging. You can still create a custom chain rig manually.";
    }

    function metricRow(label, value) {
        const row = document.createElement("div");
        row.className = "autorig-metric-row";
        const labelEl = document.createElement("span");
        labelEl.className = "autorig-metric-label";
        labelEl.textContent = label;
        const valueEl = document.createElement("span");
        valueEl.className = "autorig-metric-value";
        valueEl.textContent = value;
        row.appendChild(labelEl);
        row.appendChild(valueEl);
        return row;
    }

    function percent(value) {
        return Number.isFinite(value) ? `${Math.round(value * 100)}%` : "--";
    }

    function renderModal(item) {
        ensureModal();
        if (!item) return;
        const analysis = analysisFor(item) || window.Poser3DAutoRigAnalysis?.inspect?.(item.root, { boneMap: item.boneMap || {} }) || {};
        const report = item.assetReport || {};
        const state = item.autoRig ?
            (item.autoRig.rig_type === "nonhumanoid" ? "generated_custom_rig" : "generated_humanoid_rig") :
            (analysis.rig_state || report.rig_state || "unrigged_unknown");
        titleEl.textContent = `Auto-rig readiness — ${item.name}`;
        statusBadgeEl.textContent = state.replace(/_/g, " ");
        statusBadgeEl.dataset.status = state;
        summaryEl.textContent = stateSummary(state, item);
        setInspectionPresentation(window.Poser3DAutoRigInspect?.active?.()?.item === item);
        lockNoticeEl.hidden = item.locked !== true;
        if (estimateBtn) estimateBtn.hidden = state !== "unrigged_humanoid_candidate" || Boolean(item.autoRig);
        if (adjustBtn) adjustBtn.hidden = !item.autoRig || item.locked === true;
        if (freeformBtn) freeformBtn.hidden = Boolean(item.autoRig) || item.locked === true;
        if (inspectionEl) {
            inspectionEl.hidden = !item.autoRig;
            if (item.autoRig && inspectBoneSelect) {
                const currentValue = inspectBoneSelect.value;
                inspectBoneSelect.replaceChildren();
                (item.autoRig.skeleton?.bone_slots || []).forEach((slot) => {
                    const option = document.createElement("option");
                    option.value = slot;
                    option.textContent = slot;
                    inspectBoneSelect.appendChild(option);
                });
                if ((item.autoRig.skeleton?.bone_slots || []).includes(currentValue)) inspectBoneSelect.value = currentValue;
                else inspectBoneSelect.value = item.autoRig.skeleton?.bone_slots?.includes("RightForeArm") ? "RightForeArm" : item.autoRig.skeleton?.bone_slots?.[0] || "";
            }
        }

        metricsEl.replaceChildren();
        metricsEl.appendChild(metricRow("Rig family", analysis.rig_family || "none detected"));
        metricsEl.appendChild(metricRow("Meshes / vertices / triangles", `${analysis.mesh_count ?? report.mesh_count ?? 0} / ${analysis.vertex_count ?? report.vertex_count ?? 0} / ${analysis.triangle_count ?? report.triangle_count ?? 0}`));
        metricsEl.appendChild(metricRow("Connected components", analysis.connected_component_count == null ? `not counted${analysis.connected_component_count_exact === false ? " (large mesh)" : ""}` : String(analysis.connected_component_count)));
        metricsEl.appendChild(metricRow("Dimensions H×W×D", `${analysis.height ?? "--"} × ${analysis.width ?? "--"} × ${analysis.depth ?? "--"} m`));
        metricsEl.appendChild(metricRow("Humanoid confidence", percent(analysis.humanoid_confidence)));
        metricsEl.appendChild(metricRow("Symmetry", percent(analysis.symmetry_score)));
        metricsEl.appendChild(metricRow("Orientation confidence", percent(analysis.orientation_confidence)));
        metricsEl.appendChild(metricRow("Floor contact confidence", percent(analysis.floor_contact_confidence)));
        metricsEl.appendChild(metricRow("Performance class", analysis.performance_class || "unknown"));
        if (item.autoRig?.validation) {
            metricsEl.appendChild(metricRow("Generated rig validation", item.autoRig.validation.passed ? "passed" : "warnings"));
            metricsEl.appendChild(metricRow("Unweighted vertices", String(item.autoRig.validation.totals?.unweighted_count ?? 0)));
            metricsEl.appendChild(metricRow("Max influence count", String(item.autoRig.validation.totals?.max_influences ?? 0)));
        }

        reasonsEl.replaceChildren();
        const reasons = item.autoRig?.rig_type === "nonhumanoid" ?
            ["Generated custom NR chains intentionally skip canonical humanoid slots."] :
            (Array.isArray(analysis.classification_reasons) ? analysis.classification_reasons : ["No analysis reasons are available."]);
        reasons.forEach((reason) => {
            const li = document.createElement("li");
            li.textContent = reason;
            reasonsEl.appendChild(li);
        });
        warningsEl.replaceChildren();
        const warnings = Array.isArray(analysis.warnings) ? analysis.warnings.slice() : [];
        (item.autoRig?.validation?.issues || []).forEach((issue) => warnings.push(`Generated rig validation: ${issue}`));
        ["Left", "Right"].forEach((side) => {
            const status = item.autoRig?.finger_status?.[side];
            if (status && status.state !== "detected") warnings.push(`${side} hand uses a mitten rig: ${window.Poser3DAutoRigSkeleton?.describeMittenReason?.(status.reason) || "not enough separated finger confidence"}.`);
        });
        if (!warnings.length) {
            const li = document.createElement("li");
            li.textContent = "No diagnostic warnings.";
            warningsEl.appendChild(li);
        } else {
            warnings.forEach((warning) => {
                const li = document.createElement("li");
                li.textContent = warning;
                warningsEl.appendChild(li);
            });
        }
    }

    function open() {
        const item = activeTarget();
        if (!item?.root) return false;
        renderModal(item);
        modal.classList.add("active");
        modal.setAttribute("aria-hidden", "false");
        return true;
    }

    function close() {
        if (!modal) return;
        setInspectionPresentation(false);
        modal.classList.remove("active");
        modal.setAttribute("aria-hidden", "true");
    }

    function isOpen() {
        return Boolean(modal?.classList.contains("active"));
    }

    function refreshButton() {
        if (!openBtn) return;
        const item = activeTarget();
        const show = shouldShowButton(item);
        openBtn.hidden = !show;
        if (!show && isOpen()) close();
        else if (show && isOpen()) renderModal(item);
    }

    openBtn?.addEventListener("click", open);
    window.addEventListener("poser3d:active-item-changed", refreshButton);
    window.addEventListener("poser3d:humanoid-rig-changed", refreshButton);
    window.addEventListener("poser3d:object-lock-changed", () => {
        if (isOpen()) renderModal(activeTarget());
    });

    window.Poser3DAutoRigUI = {
        open,
        close,
        isOpen,
        refreshButton,
        shouldShowButton
    };
})();
