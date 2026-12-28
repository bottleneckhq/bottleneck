export type EpicFieldValues = { title: string; body: string };

export const emptyEpicFields: EpicFieldValues = { title: "", body: "" };

/** The title and body of a new epic, or of a task drafted in one. */
export function EpicFields({
  titleLabel,
  bodyLabel,
  value,
  onChange,
}: {
  titleLabel: string;
  bodyLabel: string;
  value: EpicFieldValues;
  onChange: (value: EpicFieldValues) => void;
}) {
  return (
    <>
      <label>
        {titleLabel}
        <input
          required
          maxLength={200}
          value={value.title}
          onChange={(event) => onChange({ ...value, title: event.target.value })}
        />
      </label>
      <label>
        {bodyLabel}
        <textarea
          maxLength={12000}
          rows={3}
          value={value.body}
          onChange={(event) => onChange({ ...value, body: event.target.value })}
        />
      </label>
    </>
  );
}
