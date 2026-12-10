import { useForm } from "react-hook-form";
import { useState } from "react";
import { ArrowDown, ArrowUp, RotateCcw, UserRound, X } from "lucide-react";
import type { FamilyMember } from "../types/questionnaire.ts";
import { normalizeFamilySide } from "../utils/familyPeople.ts";
import type { MoodboardEditPatch, MoodboardEditValue, MoodboardPage } from "./types.ts";
import { moodboardPatchKey } from "./corrections.ts";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";

const RELATIONSHIPS = [
  "Mother",
  "Father",
  "Sibling",
  "Grandparent",
  "Uncle or Aunt",
  "Cousin",
  "Close friend",
  "Other",
] as const;

type IdentityField = "name" | "relationship" | "side";
type EditableSide = "bride" | "groom" | "both";

interface PersonForm {
  id: string;
  scope: "global" | "moodboard";
  original: {
    name: string;
    relationship: string;
    side: EditableSide;
    mustCapture: boolean;
  };
}

interface PersonFormValues {
  name: string;
  relationship: string;
  side: EditableSide;
  mustCapture: boolean;
}

interface MoodboardEditPanelProps {
  basePage: MoodboardPage;
  page: MoodboardPage;
  rawPeople: FamilyMember[];
  firstRoleLabel?: string;
  secondRoleLabel?: string;
  patches: MoodboardEditPatch[];
  onSetPatch: (
    target: MoodboardEditPatch["target"],
    entityId: string,
    field: string,
    sourceValue: MoodboardEditValue,
    value: MoodboardEditValue,
    pageId?: string,
  ) => void;
  onEditPerson: (
    person: FamilyMember,
    fields: Partial<Pick<FamilyMember, IdentityField | "mustCapture">>,
    scope: "global" | "moodboard",
  ) => void;
  onRestore: (key: string) => void;
}

const patchValue = (
  patches: MoodboardEditPatch[],
  target: MoodboardEditPatch["target"],
  entityId: string,
  field: string,
  pageId?: string,
) => patches.find((patch) =>
  patch.target === target
  && patch.entityId === entityId
  && patch.field === field
  && (patch.pageId || undefined) === pageId
  && patch.scope === "moodboard",
);

export const MoodboardEditPanel = ({
  basePage,
  page,
  rawPeople,
  firstRoleLabel = "Bride",
  secondRoleLabel = "Groom",
  patches,
  onSetPatch,
  onEditPerson,
  onRestore,
}: MoodboardEditPanelProps) => {
  const [selectedPerson, setSelectedPerson] = useState<PersonForm | null>(null);
  const personForm = useForm<PersonFormValues>({
    mode: "onChange",
    defaultValues: { name: "", relationship: "Mother", side: "bride", mustCapture: false },
  });
  const rawPeopleById = new Map(rawPeople.map((person) => [person.id, person]));
  const removedPeople = patches
    .filter((patch) => patch.target === "person" && patch.field === "removed" && patch.value === true)
    .map((patch) => rawPeopleById.get(patch.entityId))
    .filter((person): person is FamilyMember => Boolean(person));

  const updatePageText = (field: "title" | "subtitle", value: string) => {
    const sourceValue = field === "title" ? basePage.title : basePage.subtitle;
    onSetPatch("page", page.id, field, sourceValue, value);
  };

  const imageOrderPatch = patchValue(patches, "order", page.id, "images");
  const imageOrder = (imageOrderPatch?.value as string[] | undefined)
    || page.images.map((image) => image.id);
  const moveImage = (imageId: string, offset: -1 | 1) => {
    const ordered = [...(imageOrderPatch?.value as string[] | undefined || basePage.images.map((image) => image.id))];
    const from = ordered.indexOf(imageId);
    const to = from + offset;
    if (from < 0 || to < 0 || to >= ordered.length) return;
    [ordered[from], ordered[to]] = [ordered[to], ordered[from]];
    onSetPatch("order", page.id, "images", basePage.images.map((image) => image.id), ordered);
  };

  const peopleOrderPatch = patchValue(patches, "order", page.id, "people");
  const peopleOrder = (peopleOrderPatch?.value as string[] | undefined)
    || page.people.map((person) => person.id);
  const movePerson = (personId: string, offset: -1 | 1) => {
    const ordered = [...(peopleOrderPatch?.value as string[] | undefined || basePage.people.map((person) => person.id))];
    const from = ordered.indexOf(personId);
    const to = from + offset;
    if (from < 0 || to < 0 || to >= ordered.length) return;
    [ordered[from], ordered[to]] = [ordered[to], ordered[from]];
    onSetPatch("order", page.id, "people", basePage.people.map((person) => person.id), ordered);
  };

  const openPersonEditor = (person: FamilyMember) => {
    const normalizedSide = normalizeFamilySide(person.side);
    const existingScope =
      patches.find((patch) =>
        patch.target === "person"
        && patch.entityId === person.id
        && ["name", "relationship", "side"].includes(patch.field),
      )?.scope || "global";
    const side = normalizedSide === "bride" ? "bride" : normalizedSide === "groom" ? "groom" : "both";
    setSelectedPerson({
      id: person.id,
      scope: existingScope,
      original: {
        name: person.name,
        relationship: person.relationship,
        side,
        mustCapture: person.mustCapture,
      },
    });
    personForm.reset({
      name: person.name,
      relationship: person.relationship,
      side,
      mustCapture: person.mustCapture,
    });
  };

  const savePerson = (values: PersonFormValues) => {
    if (!selectedPerson || !values.name.trim()) return;
    if (!RELATIONSHIPS.includes(values.relationship as typeof RELATIONSHIPS[number])) return;
    const person = rawPeopleById.get(selectedPerson.id);
    if (!person) return;
    const changedFields: Partial<Pick<FamilyMember, IdentityField | "mustCapture">> = {};
    if (values.name.trim() !== selectedPerson.original.name) changedFields.name = values.name.trim();
    if (values.relationship !== selectedPerson.original.relationship) changedFields.relationship = values.relationship;
    if (values.side !== selectedPerson.original.side) changedFields.side = values.side;
    if (values.mustCapture !== selectedPerson.original.mustCapture) changedFields.mustCapture = values.mustCapture;
    onEditPerson(person, changedFields, selectedPerson.scope);
    setSelectedPerson(null);
  };

  return (
    <div className="moodboard-edit-panel rounded-2xl border border-[#D8C6A5] bg-[#FFFCF7] p-4 sm:p-5 space-y-5" data-testid="moodboard-edit-panel">
      <div className="border-b border-[#E8DFD3] pb-3">
        <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-[#8C7043]">Admin editing</p>
        <h3 className="text-sm font-semibold text-[#2A2420]">Edit this page</h3>
        <p className="text-xs text-[#766B5F] mt-1">Changes preview immediately and stay unsaved until you choose Save.</p>
      </div>

      <div className="grid sm:grid-cols-2 gap-3">
        <label className="text-xs font-medium text-[#51483E] space-y-1">
          <span>Page title</span>
          <input
            aria-label="Page title"
            data-testid="input-moodboard-page-title"
            value={page.title}
            onChange={(event) => updatePageText("title", event.target.value)}
            className="w-full rounded-lg border border-[#DED4C6] bg-white px-3 py-2 text-sm"
          />
          {patchValue(patches, "page", page.id, "title") && (
            <button type="button" data-testid="button-restore-page-title" onClick={() => onRestore(moodboardPatchKey("page", page.id, "title"))} className="inline-flex items-center gap-1 text-[#8C7043] hover:underline">
              <RotateCcw className="w-3 h-3" /> Restore original
            </button>
          )}
        </label>
        <label className="text-xs font-medium text-[#51483E] space-y-1">
          <span>Page subtitle</span>
          <input
            aria-label="Page subtitle"
            data-testid="input-moodboard-page-subtitle"
            value={page.subtitle}
            onChange={(event) => updatePageText("subtitle", event.target.value)}
            className="w-full rounded-lg border border-[#DED4C6] bg-white px-3 py-2 text-sm"
          />
          {patchValue(patches, "page", page.id, "subtitle") && (
            <button type="button" data-testid="button-restore-page-subtitle" onClick={() => onRestore(moodboardPatchKey("page", page.id, "subtitle"))} className="inline-flex items-center gap-1 text-[#8C7043] hover:underline">
              <RotateCcw className="w-3 h-3" /> Restore original
            </button>
          )}
        </label>
      </div>

      {basePage.images.length > 0 && (
        <section className="space-y-2">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-[#88724F]">Images and captions</h4>
          <div className="space-y-2">
            {basePage.images.map((baseImage) => {
              const currentImage = page.images.find((image) => image.id === baseImage.id);
              const visible = Boolean(currentImage);
              const labelPatch = patchValue(patches, "image", baseImage.id, "label", page.id);
              const visibilityPatch = patchValue(patches, "image", baseImage.id, "visible", page.id);
              const currentLabel = currentImage?.label || (labelPatch?.value as string | undefined) || baseImage.label;
              const position = imageOrder.indexOf(baseImage.id);
              return (
                <div key={baseImage.id} className="grid grid-cols-1 sm:grid-cols-[auto_minmax(0,1fr)_auto] gap-2 items-center rounded-xl border border-[#E8DFD3] bg-white p-2.5">
                  <label className="flex items-center gap-2 text-xs whitespace-nowrap">
                    <input
                      type="checkbox"
                      data-testid={`input-image-visible-${baseImage.id}`}
                      checked={visible}
                      onChange={(event) => onSetPatch("image", baseImage.id, "visible", true, event.target.checked, page.id)}
                      aria-label={`${visible ? "Hide" : "Show"} image ${baseImage.label}`}
                    />
                    {visible ? "Visible" : "Hidden"}
                  </label>
                  <div className="min-w-0">
                    <input
                      aria-label={`Caption for ${baseImage.label}`}
                      data-testid={`input-image-caption-${baseImage.id}`}
                      value={currentLabel}
                      onChange={(event) => onSetPatch("image", baseImage.id, "label", baseImage.label, event.target.value, page.id)}
                      className="w-full rounded-lg border border-[#E7DED2] px-2.5 py-1.5 text-xs"
                    />
                    {labelPatch && (
                      <button type="button" data-testid={`button-restore-image-caption-${baseImage.id}`} onClick={() => onRestore(labelPatch.key)} className="text-[11px] text-[#8C7043] hover:underline mt-1">Restore caption</button>
                    )}
                  </div>
                  <div className="flex gap-1 justify-end sm:justify-start">
                    <button type="button" data-testid={`button-move-image-up-${baseImage.id}`} aria-label={`Move image ${baseImage.label} up`} disabled={position <= 0} onClick={() => moveImage(baseImage.id, -1)} className="p-1 rounded hover:bg-[#F6F0E7] disabled:opacity-30"><ArrowUp className="w-4 h-4" /></button>
                    <button type="button" data-testid={`button-move-image-down-${baseImage.id}`} aria-label={`Move image ${baseImage.label} down`} disabled={position < 0 || position >= imageOrder.length - 1} onClick={() => moveImage(baseImage.id, 1)} className="p-1 rounded hover:bg-[#F6F0E7] disabled:opacity-30"><ArrowDown className="w-4 h-4" /></button>
                    {visibilityPatch && <button type="button" data-testid={`button-restore-image-visibility-${baseImage.id}`} onClick={() => onRestore(visibilityPatch.key)} className="text-[11px] text-[#8C7043] hover:underline">Reset</button>}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {basePage.people.length > 0 && (
        <section className="space-y-2">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-[#88724F]">Important people</h4>
          <div className="space-y-2">
            {page.people.map((person) => {
              const sourcePerson = rawPeopleById.get(person.id);
              const position = peopleOrder.indexOf(person.id);
              const capturePatch = patchValue(patches, "person", person.id, "mustCapture");
              const photoPatch = patchValue(patches, "person", person.id, "photoVisible");
              return (
                <div key={person.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-[#E8DFD3] bg-white p-2.5">
                  <UserRound className="w-4 h-4 text-[#A9875A] shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-[#2A2420]">{person.name}</p>
                    <p className="truncate text-xs text-[#766B5F]">{person.relationship} · {person.side}</p>
                  </div>
                  <button type="button" data-testid={`button-edit-person-${person.id}`} onClick={() => openPersonEditor(person)} className="rounded-lg border border-[#DED4C6] px-2.5 py-1.5 text-xs hover:bg-[#FAF7F2]">Edit details</button>
                  <button type="button" data-testid={`button-move-person-up-${person.id}`} aria-label={`Move ${person.name} up`} disabled={position <= 0} onClick={() => movePerson(person.id, -1)} className="p-1 rounded hover:bg-[#F6F0E7] disabled:opacity-30"><ArrowUp className="w-4 h-4" /></button>
                  <button type="button" data-testid={`button-move-person-down-${person.id}`} aria-label={`Move ${person.name} down`} disabled={position < 0 || position >= peopleOrder.length - 1} onClick={() => movePerson(person.id, 1)} className="p-1 rounded hover:bg-[#F6F0E7] disabled:opacity-30"><ArrowDown className="w-4 h-4" /></button>
                  <button
                    type="button"
                    data-testid={`button-remove-person-${person.id}`}
                    onClick={() => {
                      if (!window.confirm(`Remove ${person.name} from this moodboard? The couple's saved answer will remain unchanged.`)) return;
                      onSetPatch("person", person.id, "removed", false, true);
                    }}
                    className="rounded-lg px-2 py-1.5 text-xs text-red-700 hover:bg-red-50"
                  >
                    Remove
                  </button>
                  <label className="flex items-center gap-1.5 text-xs text-[#5C5145]">
                    <input
                      type="checkbox"
                      data-testid={`input-person-portrait-${person.id}`}
                      checked={Boolean(person.photoUrl)}
                      disabled={!sourcePerson?.photoUrl}
                      onChange={(event) => onSetPatch("person", person.id, "photoVisible", Boolean(sourcePerson?.photoUrl), event.target.checked)}
                    />
                    Show portrait
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-[#5C5145]">
                    <input
                      type="checkbox"
                      data-testid={`input-person-must-capture-${person.id}`}
                      checked={person.mustCapture}
                      onChange={(event) => onSetPatch("person", person.id, "mustCapture", Boolean(sourcePerson?.mustCapture), event.target.checked)}
                    />
                    Must capture
                  </label>
                  {capturePatch && <button type="button" data-testid={`button-restore-person-capture-${person.id}`} onClick={() => onRestore(capturePatch.key)} className="text-[11px] text-[#8C7043] hover:underline">Restore mark</button>}
                  {photoPatch && <button type="button" data-testid={`button-restore-person-portrait-${person.id}`} onClick={() => onRestore(photoPatch.key)} className="text-[11px] text-[#8C7043] hover:underline">Restore portrait</button>}
                </div>
              );
            })}
          </div>
          {removedPeople.length > 0 && (
            <div className="rounded-xl bg-[#F8F3EB] p-3 space-y-2">
              <p className="text-xs font-semibold text-[#6B5A42]">Hidden people</p>
              {removedPeople.map((person) => {
                const patch = patchValue(patches, "person", person.id, "removed");
                return (
                  <div key={person.id} className="flex items-center justify-between gap-3 text-xs">
                    <span>{person.name} · {person.relationship}</span>
                    {patch && <button type="button" data-testid={`button-restore-removed-person-${person.id}`} onClick={() => onRestore(patch.key)} className="inline-flex items-center gap-1 text-[#8C7043] hover:underline"><RotateCcw className="w-3 h-3" /> Restore</button>}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {selectedPerson && (
        <div className="fixed inset-0 z-[80] bg-black/40 p-4 flex items-center justify-center" role="presentation">
          <Form {...personForm}>
            <form data-testid="form-edit-person" onSubmit={personForm.handleSubmit(savePerson)}>
              <section role="dialog" aria-modal="true" aria-labelledby="moodboard-person-edit-title" className="moodboard-person-dialog w-full max-w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl border border-[#E8DFD3] bg-[#FFFCF7] p-5 shadow-xl space-y-4">
                <div className="flex items-center justify-between">
                  <h3 id="moodboard-person-edit-title" className="font-semibold text-[#2A2420]">Edit family member</h3>
                  <button type="button" data-testid="button-close-person-dialog" aria-label="Close edit person dialog" onClick={() => setSelectedPerson(null)} className="p-1 rounded hover:bg-[#F6F0E7]"><X className="w-4 h-4" /></button>
                </div>
                <FormField
                  control={personForm.control}
                  name="name"
                  rules={{ required: "Please enter a name." }}
                  render={({ field }) => (
                    <FormItem className="space-y-1 text-xs font-medium">
                      <FormLabel>Name</FormLabel>
                      <FormControl><input {...field} data-testid="input-person-name" className="w-full rounded-lg border border-[#DED4C6] px-3 py-2 text-sm" /></FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <div className="grid sm:grid-cols-2 gap-3">
                  <FormField
                    control={personForm.control}
                    name="relationship"
                    rules={{ validate: (value) => RELATIONSHIPS.includes(value as typeof RELATIONSHIPS[number]) || "Choose a listed relationship." }}
                    render={({ field }) => (
                      <FormItem className="space-y-1 text-xs font-medium">
                        <FormLabel>Relationship</FormLabel>
                        <FormControl>
                          <select {...field} data-testid="select-person-relationship" className="w-full rounded-lg border border-[#DED4C6] bg-white px-3 py-2 text-sm">
                            {RELATIONSHIPS.map((relationship) => <option key={relationship} value={relationship}>{relationship}</option>)}
                          </select>
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={personForm.control}
                    name="side"
                    render={({ field }) => (
                      <FormItem className="space-y-1 text-xs font-medium">
                        <FormLabel>Family side</FormLabel>
                        <FormControl>
                          <select {...field} data-testid="select-person-side" className="w-full rounded-lg border border-[#DED4C6] bg-white px-3 py-2 text-sm">
                            <option value="bride">{firstRoleLabel}&apos;s side</option>
                            <option value="groom">{secondRoleLabel}&apos;s side</option>
                            <option value="both">Shared / unassigned</option>
                          </select>
                        </FormControl>
                      </FormItem>
                    )}
                  />
                </div>
                <FormField
                  control={personForm.control}
                  name="mustCapture"
                  render={({ field }) => (
                    <FormItem className="flex items-center gap-2 space-y-0 text-sm">
                      <FormControl>
                        <input type="checkbox" data-testid="input-dialog-must-capture" checked={field.value} onChange={field.onChange} onBlur={field.onBlur} name={field.name} ref={field.ref} />
                      </FormControl>
                      <FormLabel>Mark as must capture</FormLabel>
                    </FormItem>
                  )}
                />
                <fieldset className="space-y-2 rounded-xl border border-[#E8DFD3] p-3">
                  <legend className="px-1 text-xs font-semibold text-[#6B5A42]">Apply name, relationship, and side corrections</legend>
                  <label className="flex items-start gap-2 text-sm">
                    <input type="radio" data-testid="input-correction-scope-global" name="moodboard-correction-scope" checked={selectedPerson.scope === "global"} onChange={() => setSelectedPerson({ ...selectedPerson, scope: "global" })} />
                    <span><strong>Fix everywhere</strong><span className="block text-xs text-[#766B5F]">Update this admin view, cheat sheet, briefs, and AI brief. Couple answers stay unchanged.</span></span>
                  </label>
                  <label className="flex items-start gap-2 text-sm">
                    <input type="radio" data-testid="input-correction-scope-moodboard" name="moodboard-correction-scope" checked={selectedPerson.scope === "moodboard"} onChange={() => setSelectedPerson({ ...selectedPerson, scope: "moodboard" })} />
                    <span><strong>This moodboard only</strong><span className="block text-xs text-[#766B5F]">Only this moodboard and its downloads use the correction.</span></span>
                  </label>
                </fieldset>
                <div className="flex justify-end gap-2">
                  <button type="button" data-testid="button-cancel-person-edit" onClick={() => setSelectedPerson(null)} className="rounded-lg border border-[#DED4C6] px-3 py-2 text-sm">Cancel</button>
                  <button type="submit" data-testid="button-apply-person-edit" disabled={personForm.formState.isSubmitting} className="rounded-lg bg-[#1A1A1A] px-4 py-2 text-sm text-white disabled:opacity-40">Apply changes</button>
                </div>
              </section>
            </form>
          </Form>
        </div>
      )}
    </div>
  );
};
