import {
  MINI_BOARD_MAX,
  MINI_BOARD_PLACE_LABELS,
  MINI_BOARD_PLACES,
  MINI_NOTICE_KINDS,
  type MiniBoardEntry,
  type MiniNoticeKind,
  type MiniSettings,
  miniBoardEntrySchema,
} from "@hb/contracts";
import { Plus, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { refused } from "../../../lib/activities";
import { useSettingsSaved } from "../../../lib/admin-settings";
import { useMiniSettings, useSaveMiniSettings } from "../../../lib/notices";
import { PageSection } from "../../page/page";
import { Button } from "../../ui/button";
import { Field, Switch, TextInput } from "../../ui/field";
import { Reveal } from "../../ui/reveal";
import { SettingsFormBody, useUnsaved } from "./admin-settings-form";

const kindWords: Record<MiniNoticeKind, { label: string; hint: string }> = {
  opening: {
    label: "等的红包开放了",
    hint: "在定时红包上点了“开放时通知我”的人，开放时收到。只用微通知，不发邮件",
  },
  draw: { label: "限时开奖中奖了", hint: "报名后同意过的人，中奖时收到" },
  square: {
    label: "红包广场有新红包",
    hint: "在红包广场或小程序首页预留了微通知的人，每个新红包开放时收到。只用微通知，不发邮件",
  },
  judge: {
    label: "判定器的通知",
    hint: "为代码判定红包预留了微通知的人，红包有新消息时收到。关着时不用预留，也不发。只用微通知，不发邮件",
  },
};

/**
 * What was changed here and nothing else: the rest follows what is saved,
 * also when that is newer than what the change began from.
 */
type Edits = {
  /** The version they began from: a save after another's is a 409. */
  base: number;
  noticesOn?: boolean;
  kinds: Partial<Record<MiniNoticeKind, boolean>>;
  sendOn?: boolean;
  /** 公告 written or added here, by id. */
  entries: Record<string, MiniBoardEntry>;
  removed: string[];
};
const noEdits = (base: number): Edits => ({
  base,
  kinds: {},
  entries: {},
  removed: [],
});

/** The settings with the edits in: what the form shows, and saves. */
function withEdits(saved: MiniSettings, edits: Edits | null) {
  if (!edits)
    return {
      noticesOn: saved.noticesOn,
      kinds: saved.kinds,
      sendOn: saved.sendOn,
      board: saved.board,
    };
  const known = new Set(saved.board.map(({ id }) => id));
  return {
    noticesOn: edits.noticesOn ?? saved.noticesOn,
    kinds: { ...saved.kinds, ...edits.kinds },
    sendOn: edits.sendOn ?? saved.sendOn,
    board: [
      ...saved.board.map((entry) => edits.entries[entry.id] ?? entry),
      ...Object.values(edits.entries).filter(({ id }) => !known.has(id)),
    ].filter(({ id }) => !edits.removed.includes(id)),
  };
}

const onOff = (label: string, was: boolean, is: boolean) =>
  was === is
    ? []
    : [
        {
          name: label,
          text: `${label} ${was ? "开" : "关"} → ${is ? "开" : "关"}`,
        },
      ];

/** What the edits change, as the bar with 保存 says it. */
function changesOf(
  saved: ReturnType<typeof withEdits>,
  shown: ReturnType<typeof withEdits>,
) {
  const was = saved.board.length;
  const is = shown.board.length;
  return [
    ...onOff("开放微通知", saved.noticesOn, shown.noticesOn),
    ...MINI_NOTICE_KINDS.flatMap((kind) =>
      onOff(kindWords[kind].label, saved.kinds[kind], shown.kinds[kind]),
    ),
    ...onOff("开放在小程序里发红包", saved.sendOn, shown.sendOn),
    ...(JSON.stringify(shown.board) === JSON.stringify(saved.board)
      ? []
      : [
          {
            name: "公告",
            text: was === is ? "公告的内容" : `公告 ${was} 条 → ${is} 条`,
          },
        ]),
  ];
}

/**
 * 社区小程序 (docs/mini-app-design.md §11): 微通知's switch and each
 * kind's, and 公告, which reach the app without a new version. Saved against
 * the version read; in effect at once.
 */
export function MiniSettingsSection() {
  const saved = useMiniSettings().data?.settings;
  return saved && <MiniForm saved={saved} />;
}

function MiniForm({ saved }: { saved: MiniSettings }) {
  const save = useSaveMiniSettings();
  const settled = useSettingsSaved();
  const [edits, setEdits] = useState<Edits | null>(null);
  const shown = withEdits(saved, edits);
  const changes = edits ? changesOf(withEdits(saved, null), shown) : [];
  const changed = changes.length > 0;
  const wrong = shown.board.findIndex(
    (entry) => !miniBoardEntrySchema.safeParse(entry).success,
  );
  const full = shown.board.length > MINI_BOARD_MAX;
  /** Pressed 保存设置 with a 公告 not right yet: every fault shows. */
  const [tried, setTried] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Beaten by another save: the next one goes from what it left. */
  const [rebase, setRebase] = useState(false);
  const boardRef = useRef<HTMLDivElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  // 网站设置 marks the group, and asks once on leaving for all of them.
  useUnsaved(changed && !save.isPending);
  useEffect(() => {
    if (!done) return;
    const timer = window.setTimeout(() => setDone(false), 2400);
    return () => window.clearTimeout(timer);
  }, [done]);
  const edit = (change: (edits: Edits) => Edits) =>
    setEdits((current) => change(current ?? noEdits(saved.version)));
  const write = (entry: MiniBoardEntry) =>
    edit((now) => ({
      ...now,
      entries: { ...now.entries, [entry.id]: entry },
    }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!edits || !changed || save.isPending) return;
    setDone(false);
    if (wrong >= 0 || full) {
      setTried(true);
      setError(
        full
          ? `最多 ${MINI_BOARD_MAX} 条公告，先删掉几条。`
          : `第 ${wrong + 1} 条公告还没填好。`,
      );
      requestAnimationFrame(() =>
        boardRef.current
          ?.querySelector<HTMLElement>("[aria-invalid=true]")
          ?.focus(),
      );
      return;
    }
    setError(null);
    try {
      const { settings } = await save.mutateAsync({
        expectedVersion: edits.base,
        ...shown,
      });
      // Changed again while it was being saved: those are kept.
      setEdits((current) =>
        current === edits
          ? null
          : current && { ...current, base: settings.version },
      );
      setTried(false);
      setDone(true);
      settled();
    } catch (failure) {
      const beaten = refused(failure) && failure.status === 409;
      if (beaten) setRebase(true);
      setError(
        beaten
          ? "保存没有完成：这里刚在别处改过。你没动过的几项已经换成最新的，你改的还在，确认后再保存一次。"
          : refused(failure)
            ? failure.message
            : "保存结果未知：网络或服务出了问题。稍后刷新，看看是否已经生效。",
      );
    }
  };
  // After a 409 the settings are read again: the edits go on from those.
  useEffect(() => {
    if (!rebase || !edits || saved.version === edits.base) return;
    setRebase(false);
    setEdits({ ...edits, base: saved.version });
  }, [rebase, edits, saved.version]);

  return (
    <PageSection
      title="社区小程序"
      description="微通知要用户在小程序里点同意，同意一次加 1 条，由社区直接私信，不占邮件额度。0.3.0 以前的小程序没有这些功能。"
    >
      <SettingsFormBody
        // 保存 is there whatever is wrong with a 公告: pressed, it says
        // which one and goes to it.
        form={{
          changes,
          changed,
          ok: true,
          busy: save.isPending,
          done,
          // With the changes undone there is nothing it is about.
          error: changed ? error : null,
          reset: () => {
            setEdits(null);
            setTried(false);
            setError(null);
          },
          submit,
        }}
      >
        <Switch
          checked={shown.noticesOn}
          onChange={(noticesOn) => edit((now) => ({ ...now, noticesOn }))}
          label="开放微通知"
          description="关着的时候只有站长能在小程序的测试页里试。"
        />
        <Reveal show={!shown.noticesOn}>
          <p className="text-xs text-warning">
            微通知关着，下面四项现在不起作用。
          </p>
        </Reveal>
        {MINI_NOTICE_KINDS.map((kind) => (
          <Switch
            key={kind}
            checked={shown.kinds[kind]}
            disabled={!shown.noticesOn}
            onChange={(on) =>
              edit((now) => ({ ...now, kinds: { ...now.kinds, [kind]: on } }))
            }
            label={kindWords[kind].label}
            description={kindWords[kind].hint}
          />
        ))}
        <Switch
          checked={shown.sendOn}
          onChange={(sendOn) => edit((now) => ({ ...now, sendOn }))}
          label="开放在小程序里发红包"
          description="0.4.0 起的小程序有。关着的时候只有站长能在小程序里发，别人点“发红包”会去红包站。"
        />
        <div className="grid gap-1">
          <b className="text-sm font-semibold text-ink">公告</b>
          <p className="text-xs text-ink-3">
            保存后马上显示在小程序里，不用重新送审。可以带一个按钮，打开红包站的页面。最多{" "}
            {MINI_BOARD_MAX} 条。
          </p>
        </div>
        <div ref={boardRef} className="contents">
          {shown.board.map((entry, index) => (
            <BoardEntry
              key={entry.id}
              index={index}
              entry={entry}
              tried={tried}
              onChange={(next) => write({ ...entry, ...next })}
              onRemove={() => {
                edit((now) => ({
                  ...now,
                  removed: [...now.removed, entry.id],
                }));
                // The button pressed is gone with it.
                requestAnimationFrame(() => addRef.current?.focus());
              }}
            />
          ))}
        </div>
        {shown.board.length < MINI_BOARD_MAX && (
          <Button
            ref={addRef}
            size="sm"
            variant="quiet"
            className="justify-self-start self-start"
            onClick={() =>
              write({
                id: crypto.randomUUID(),
                places: ["home"],
                text: "",
                label: "",
                to: "",
                maxVersion: null,
                on: true,
              })
            }
          >
            <Plus aria-hidden="true" />
            加一条公告
          </Button>
        )}
      </SettingsFormBody>
    </PageSection>
  );
}

function BoardEntry({
  index,
  entry,
  tried,
  onChange,
  onRemove,
}: {
  index: number;
  entry: MiniBoardEntry;
  /** A save was tried: an empty 内容 says so too. */
  tried: boolean;
  onChange: (next: Partial<MiniBoardEntry>) => void;
  onRemove: () => void;
}) {
  const id = useId();
  const parsed = miniBoardEntrySchema.safeParse(entry);
  const problem = (field: keyof MiniBoardEntry) =>
    parsed.success
      ? null
      : (parsed.error.issues.find((issue) => issue.path[0] === field)
          ?.message ?? null);
  return (
    <fieldset className="grid gap-4 border-t border-line pt-4">
      <legend className="sr-only">第 {index + 1} 条公告</legend>
      <Switch
        checked={entry.on}
        onChange={(on) => onChange({ on })}
        label={`第 ${index + 1} 条`}
        description={entry.on ? "正在显示" : "先留着，不显示"}
      />
      <Field
        label="内容"
        htmlFor={`${id}-text`}
        error={entry.text || tried ? problem("text") : null}
        live
      >
        <TextInput
          id={`${id}-text`}
          invalid={Boolean((entry.text || tried) && problem("text"))}
          value={entry.text}
          maxLength={100}
          onChange={(event) => onChange({ text: event.target.value })}
        />
      </Field>
      <div className="grid gap-4 @wide/window:grid-cols-2">
        <Field
          label="按钮文字"
          optional
          htmlFor={`${id}-label`}
          error={problem("label")}
          live
        >
          <TextInput
            id={`${id}-label`}
            invalid={problem("label") !== null}
            value={entry.label}
            maxLength={12}
            onChange={(event) => onChange({ label: event.target.value })}
          />
        </Field>
        <Field
          label="按钮打开的页面"
          optional
          htmlFor={`${id}-to`}
          hint="红包站里的地址，例如 /square"
          error={problem("to")}
          live
        >
          <TextInput
            id={`${id}-to`}
            invalid={problem("to") !== null}
            mono
            value={entry.to}
            onChange={(event) => onChange({ to: event.target.value.trim() })}
          />
        </Field>
        <Field
          label="只给这个版本和更早的小程序看"
          optional
          htmlFor={`${id}-version`}
          hint="新版本已经有的功能，只提醒还没有它的旧版本"
          error={problem("maxVersion")}
          live
        >
          <TextInput
            id={`${id}-version`}
            invalid={problem("maxVersion") !== null}
            mono
            placeholder="例如 0.3.0"
            value={entry.maxVersion ?? ""}
            onChange={(event) =>
              onChange({ maxVersion: event.target.value.trim() || null })
            }
          />
        </Field>
        <fieldset
          className="grid content-start gap-2"
          aria-describedby={problem("places") ? `${id}-places` : undefined}
        >
          <legend className="mb-2 text-sm font-medium text-ink">显示在</legend>
          {MINI_BOARD_PLACES.map((place) => (
            <label
              key={place}
              className="flex items-center gap-2 text-sm text-ink"
            >
              <input
                type="checkbox"
                checked={entry.places.includes(place)}
                onChange={(event) =>
                  onChange({
                    places: MINI_BOARD_PLACES.filter((each) =>
                      each === place
                        ? event.target.checked
                        : entry.places.includes(each),
                    ),
                  })
                }
              />
              {MINI_BOARD_PLACE_LABELS[place]}
            </label>
          ))}
          {entry.places.includes("hongbao") && (
            <p className="text-xs text-ink-3">
              帖子里的红包高度是固定的，加了公告后可能要在框里滚动才能看全。
            </p>
          )}
          {problem("places") && (
            <p id={`${id}-places`} role="alert" className="text-xs text-danger">
              {problem("places")}
            </p>
          )}
        </fieldset>
      </div>
      <Button
        size="sm"
        variant="ghost"
        className="justify-self-start"
        onClick={onRemove}
      >
        <Trash2 aria-hidden="true" />
        删掉这一条
      </Button>
    </fieldset>
  );
}
