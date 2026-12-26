import {
  type MiniSendField,
  type MiniSendOptions,
  type MiniSendValue,
  miniFieldShown,
} from "@hb/contracts";
import {
  ChoiceCards,
  Field,
  Switch,
  TextArea,
  TextInput,
} from "../../web/src/components/ui/field";
import { Reveal } from "../../web/src/components/ui/reveal";
import { type Filled, OpenLink } from "./open-link";
import type { MiniSdk } from "./sdk";
import { drawn, type FieldValues } from "./send-state";

// 更多设置 as 红包站 describes them (docs/mini-app-design.md §13): each drawn
// by its type, shown as its `when` says. One of a type this version does not
// know is left out and said so; 红包站 then takes its default.

function FieldOf({
  sdk,
  field,
  value,
  error,
  onChange,
}: {
  sdk: MiniSdk;
  field: MiniSendField;
  value: MiniSendValue | undefined;
  error: string | undefined;
  onChange: (value: MiniSendValue) => void;
}) {
  const id = `more-${field.key}`;
  switch (field.type) {
    case "switch":
      return (
        <Switch
          label={field.label}
          description={field.hint}
          checked={value === true}
          onChange={onChange}
        />
      );
    case "choice":
      return (
        <Field label={field.label} hint={field.hint}>
          <ChoiceCards
            label={field.label}
            value={String(value)}
            options={field.options}
            onChange={onChange}
          />
        </Field>
      );
    case "text": {
      const props = {
        id,
        value: String(value ?? ""),
        placeholder: field.placeholder,
        invalid: Boolean(error),
      };
      return (
        <Field label={field.label} hint={field.hint} error={error} htmlFor={id}>
          {(field.lines ?? 1) > 1 ? (
            <TextArea
              {...props}
              rows={field.lines}
              onChange={(event) => onChange(event.target.value)}
            />
          ) : (
            <TextInput
              {...props}
              inputMode={field.input}
              autoComplete="off"
              onChange={(event) => onChange(event.target.value)}
            />
          )}
        </Field>
      );
    }
    case "number":
      return (
        <Field label={field.label} hint={field.hint} error={error} htmlFor={id}>
          {/* As typed: a number would lose the 1.0 on its way to 1.05. */}
          <TextInput
            id={id}
            inputMode="decimal"
            autoComplete="off"
            suffix={field.unit}
            invalid={Boolean(error)}
            value={String(value ?? "")}
            onChange={(event) => onChange(event.target.value)}
          />
        </Field>
      );
    case "note":
      return (
        <div className="grid gap-2 rounded-[16px] bg-fill px-3.5 py-3">
          <b className="text-sm font-medium text-ink">{field.label}</b>
          <p className="text-sm text-ink-2">{field.text}</p>
          {field.link && (
            <OpenLink sdk={sdk} to={field.link.to} label={field.link.label} />
          )}
        </div>
      );
  }
}

export function MoreFields({
  sdk,
  options: { fields, more },
  filled,
  typed,
  values,
  errors,
  onChange,
}: {
  sdk: MiniSdk;
  options: Pick<MiniSendOptions, "fields" | "more">;
  filled: Filled;
  /** As they were filled in, by key; one left alone is not there. */
  typed: FieldValues;
  values: FieldValues;
  errors: Record<string, string>;
  onChange: (key: string, value: MiniSendValue) => void;
}) {
  const known = fields.filter(drawn);
  const unknown = fields.filter(
    (field) => !drawn(field) && miniFieldShown(field, values),
  );
  return (
    // A column, as Reveal needs; each field brings its own gap, so one left
    // out leaves none.
    <div className="flex flex-col">
      {known.map((field) => (
        <Reveal key={field.key} show={miniFieldShown(field, values)}>
          <div className="pb-5">
            <FieldOf
              sdk={sdk}
              field={field}
              value={typed[field.key] ?? values[field.key]}
              error={errors[`more-${field.key}`]}
              onChange={(value) => onChange(field.key, value)}
            />
          </div>
        </Reveal>
      ))}
      <div className="grid gap-2 pb-2">
        {unknown.length > 0 && (
          <p className="text-xs text-ink-2">
            还有 {unknown.length} 项（
            {unknown.map((field) => field.label).join("、")}
            ）这个版本的小程序显示不了，会按默认的来。要改请到红包站发。
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <p className="min-w-0 flex-1 basis-64 text-xs text-ink-2">
            {more.rest.text}
          </p>
          <OpenLink
            sdk={sdk}
            to={more.rest.link.to}
            filled={filled}
            label={more.rest.link.label}
            aside
            size="sm"
          />
        </div>
      </div>
    </div>
  );
}
