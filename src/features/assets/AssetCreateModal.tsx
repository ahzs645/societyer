import { recordSaveShortcut } from "@/lib/dialogForm";
import { useDirtyCloseGuard } from "../../hooks/useDirtyCloseGuard";
import { useEffect, useState } from "react";
import { usePermissions } from "@/hooks/usePermissions";
import { usePermissionedMutation } from "@/hooks/usePermissionedMutation";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../convex/_generated/dataModel";
import { Modal } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { nextAssetTag, normalizeAssetForm } from "./assetUtils";
import {
  AssetFormFields,
  makeAssetFormDefaults,
  useAssetFormData,
  type AssetFormInitialValues,
  type AssetFormValue,
} from "./AssetFormFields";

export function AssetCreateModal(props: Parameters<typeof AssetCreateModalForm>[0]) {
  const { can } = usePermissions();
  if (!props.open || !can("financials:write")) return null;
  return <AssetCreateModalForm {...props} />;
}

function AssetCreateModalForm({
  open,
  onClose,
  societyId,
  initialValues,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  societyId: Id<"societies">;
  initialValues?: AssetFormInitialValues;
  onCreated?: (assetId: Id<"assets">) => void;
}) {
  const { can } = usePermissions();
  const canCreate = can("financials:write");
  const create = usePermissionedMutation(api.assets.create, canCreate);
  const toast = useToast();
  const data = useAssetFormData(societyId);

  const [initial, setInitial] = useState<AssetFormValue>(() =>
    makeAssetFormDefaults(initialValues, data.assets),
  );
  const [saving, setSaving] = useState(false);

  // This form unmounts on close. Resolve a delayed next tag once, without
  // replacing text or an explicit tag the user entered while records loaded.
  const [changes, setChanges] = useState<Partial<AssetFormValue>>({});
  const form = { ...initial, ...changes };
  useEffect(() => {
    if (!data.assets || initial.assetTag || initialValues?.assetTag != null) return;
    setInitial(prev => ({ ...prev, assetTag: nextAssetTag(data.assets!) }));
  }, [data.assets, initial.assetTag, initialValues?.assetTag]);
  const dirty = (Object.keys(changes) as (keyof AssetFormValue)[]).some(key => changes[key] !== initial[key]);
  const discard = useDirtyCloseGuard(dirty, onClose, "asset details");
  const close = () => { if (!saving) void discard(); };

  const save = async () => {
    if (!open || !canCreate || saving) return;
    const payload = normalizeAssetForm(form);
    if (!payload.assetTag || !payload.name) {
      toast.error("Asset tag and name are required");
      return;
    }
    setSaving(true);
    try {
      const id = await create({ societyId, ...payload } as any);
      toast.success("Asset created", payload.name);
      onCreated?.(id as Id<"assets">);
      onClose();
    } catch (error: any) {
      toast.error("Could not create asset", error?.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title="New asset"
      size="lg"
      footer={
        <>
          <button className="btn" onClick={close} disabled={saving}>
            Cancel
          </button>
          <button className="btn btn--accent" {...recordSaveShortcut} onClick={save} disabled={!canCreate || saving}>
            {saving ? "Creating…" : "Create"}
          </button>
        </>
      }
    >
      <AssetFormFields
        value={form}
        onChange={(patch) => setChanges((prev) => ({ ...prev, ...patch }))}
        data={data}
      />
    </Modal>
  );
}
