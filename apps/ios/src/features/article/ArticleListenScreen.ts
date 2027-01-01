import { Native } from "@effect/ui-native";
import { Pressable, VirtualList } from "@effect/ui-native/kit";
import { Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import {
  ControlNarrator,
  ListenCommandsLive,
  ListenResult,
  NarratorRequest,
  OpenListening,
  Playback,
  Voice,
  WatchNarrator,
} from "../../playback/ListenCommands";
import {
  alert,
  button,
  caption,
  colors,
  heading,
  page,
  row,
  scrollBody,
} from "../kit";

const speeds = [0.8, 1, 1.2, 1.5, 1.75, 2];

const Message = UiSchema.TaggedEnum({
  Back: {},
  Retry: {},
  Control: { request: NarratorRequest },
  ToggleVoices: {},
  PickVoice: { voice: Schema.String },
  Opened: {
    title: Schema.String,
    paragraphs: Schema.Array(Schema.String),
    voices: Schema.Array(Voice),
    playback: Playback,
  },
  OpenFailed: { message: Schema.String },
  Changed: { playback: Playback },
  ControlFailed: {},
});

const ListenView = Native.component({
  name: "ArticleListenScreen",
  props: Schema.Struct({ articleId: Schema.String, canGoBack: Schema.Boolean }),
  model: Schema.Struct({
    loading: Schema.Boolean,
    title: Schema.String,
    paragraphs: Schema.Array(Schema.String),
    voices: Schema.Array(Voice),
    playback: Schema.NullOr(Playback),
    choosingVoice: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      loading: true,
      title: "",
      paragraphs: [],
      voices: [],
      playback: null,
      choosingVoice: false,
      problem: null,
    }).run(OpenListening.make({ articleId: $.props.articleId })),
  update: {
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
    Retry: ($) =>
      $.evolve({ loading: true, problem: null }).run(
        OpenListening.make({ articleId: $.props.articleId }),
      ),
    Control: ($, { request }) => $.run(ControlNarrator.make({ request })),
    ToggleVoices: ($) => $.evolve({ choosingVoice: !$.model.choosingVoice }),
    PickVoice: ($, { voice }) =>
      $.evolve({ choosingVoice: false }).run(
        ControlNarrator.make({ request: NarratorRequest.voice({ voice }) }),
      ),
    Opened: ($, { title, paragraphs, voices, playback }) =>
      $.evolve({
        loading: false,
        title,
        paragraphs,
        voices,
        playback,
        problem: null,
      }).run(WatchNarrator.make({ revision: playback.revision })),
    OpenFailed: ($, { message }) =>
      $.evolve({ loading: false, problem: message }),
    Changed: ($, { playback }) =>
      playback.articleId !== $.props.articleId ||
      playback.revision < ($.model.playback?.revision ?? 0)
        ? $
        : $.evolve({ playback }).run(
            WatchNarrator.make({ revision: playback.revision }),
          ),
    ControlFailed: ($) =>
      $.evolve({ problem: "Playback did not respond. Try again." }),
  },
  view: (h, model) => {
    const { playback } = model;
    const index = playback?.index ?? 0;
    const playing = playback?.playing === true;
    const rate = playback?.rate ?? 1;
    const nextRate = speeds.find((speed) => speed > rate + 0.01) ?? 0.8;
    const ready = !model.loading && model.paragraphs.length > 0;
    const voiceName =
      model.voices.find(({ id }) => id === playback?.voice)?.name ??
      "Automatic";
    const seek = (next: number, play: boolean) =>
      Message.Control({
        request: NarratorRequest.seek({ index: next, play }),
      });

    return page(h).children(
      h.view
        .style({ paddingHorizontal: 24, paddingTop: 16, gap: 8 })
        .children(
          h.props.canGoBack && button(h, "Back", Message.Back()),
          heading(h, model.title === "" ? "Listen" : model.title),
          model.loading && caption(h, "Loading…"),
          !model.loading &&
            model.problem === null &&
            model.paragraphs.length === 0 &&
            caption(h, "This article has no text to read aloud."),
          model.problem !== null && alert(h, model.problem),
          model.problem !== null && button(h, "Try again", Message.Retry()),
          playback !== null &&
            playback.problem !== "" &&
            alert(h, playback.problem),
          ready &&
            caption(
              h,
              `Paragraph ${index + 1} of ${model.paragraphs.length}. Read by your device.`,
            ),
        ),
      ready &&
        model.choosingVoice &&
        scrollBody(h).children(
          row(h, {
            id: "automatic",
            title: "Automatic",
            detail: "The best installed voice for this article",
            onPress: Message.PickVoice({ voice: "" }),
          }),
          ...model.voices.map((voice) =>
            row(h, {
              id: voice.id,
              title: voice.name,
              detail: voice.detail,
              ...(voice.id === playback?.voice ? { note: "Selected" } : {}),
              onPress: Message.PickVoice({ voice: voice.id }),
            }),
          ),
        ),
      ready &&
        !model.choosingVoice &&
        VirtualList(h, {
          props: {
            keys: model.paragraphs.map((_, item) => String(item)),
            itemSize: 120,
            scrollTo: {
              target: { _tag: "Index", index },
              align: "center",
              behavior: "smooth",
              id: index,
            },
          },
          view: (list) =>
            list.list(h.scroll.style({ flex: 1 })).children(
              list.items.map((item) =>
                list
                  .item({
                    element: h.view.key(String(item)),
                    index: item,
                  })
                  .children(
                    Pressable(h, {
                      props: { pressedStyle: { opacity: 0.7 } },
                      onPress: seek(item, true),
                    })
                      .prop("accessible", true)
                      .prop("role", "button")
                      .prop("accessibilityState", { selected: item === index })
                      .style({
                        marginHorizontal: 16,
                        padding: 8,
                        borderRadius: 8,
                        backgroundColor:
                          item === index ? colors.line : colors.paper,
                      })
                      .children(
                        h.text
                          .style({
                            color: colors.ink,
                            fontSize: 18,
                            lineHeight: 27,
                          })
                          .children(model.paragraphs[item] ?? ""),
                      ),
                  ),
              ),
            ),
        }),
      ready &&
        h.view
          .style({
            padding: 12,
            gap: 4,
            borderTopWidth: 1,
            borderColor: colors.line,
          })
          .children(
            h.view
              .style({ flexDirection: "row", justifyContent: "space-around" })
              .children(
                button(h, "Previous", seek(index - 1, false), {
                  disabled: index === 0,
                }),
                button(
                  h,
                  playing ? "Pause" : "Play",
                  Message.Control({
                    request: playing
                      ? NarratorRequest.pause()
                      : NarratorRequest.play(),
                  }),
                  { primary: true },
                ),
                button(h, "Next", seek(index + 1, false), {
                  disabled: index >= model.paragraphs.length - 1,
                }),
              ),
            h.view
              .style({ flexDirection: "row", justifyContent: "space-around" })
              .children(
                button(
                  h,
                  `Speed ${rate}×`,
                  Message.Control({
                    request: NarratorRequest.rate({ rate: nextRate }),
                  }),
                ),
                button(
                  h,
                  model.choosingVoice ? "Show text" : `Voice: ${voiceName}`,
                  Message.ToggleVoices(),
                ),
              ),
          ),
    );
  },
});

export const ArticleListenScreen = Component.provide(
  ListenView,
  ListenCommandsLive,
);
