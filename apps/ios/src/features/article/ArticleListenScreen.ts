import { Native } from "@effect/ui-native";
import { Modal, Pressable, VirtualList } from "@effect/ui-native/kit";
import { Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import {
  ControlNarrator,
  ListenCommandsLive,
  NarratorRequest,
  OpenListening,
  Playback,
  Voice,
  WatchNarrator,
} from "../../playback/ListenCommands";
import { nativeButtons } from "../../ui/native";
import {
  emptyState,
  loading,
  problem,
  screen,
  screenScroll,
  symbol,
  text,
  title,
  topBar,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";

const speeds: ReadonlyArray<number> = [0.8, 1, 1.2, 1.5, 1.75, 2];

const Message = UiSchema.TaggedEnum({
  Back: {},
  Retry: {},
  Control: { request: NarratorRequest },
  DismissProblem: {},
  FollowAlong: {},
  MenuChosen: { item: Schema.String },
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
    dismissedPlaybackProblem: Schema.String,
    followRequest: Schema.Finite,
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
      dismissedPlaybackProblem: "",
      followRequest: 0,
    }).run(OpenListening.make({ articleId: $.props.articleId })),
  update: {
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
    Retry: ($) =>
      $.evolve({
        loading: true,
        problem: null,
        dismissedPlaybackProblem: "",
      }).run(OpenListening.make({ articleId: $.props.articleId })),
    Control: ($, { request }) =>
      $.evolve({ problem: null, dismissedPlaybackProblem: "" }).run(
        ControlNarrator.make({ request }),
      ),
    DismissProblem: ($) =>
      $.evolve({
        problem: null,
        dismissedPlaybackProblem: $.model.playback?.problem ?? "",
      }),
    FollowAlong: ($) => $.evolve({ followRequest: $.model.followRequest + 1 }),
    MenuChosen: ($, { item }) => {
      if (item === "follow") {
        return $.evolve({ followRequest: $.model.followRequest + 1 });
      }
      if (item === "voice") {
        return $.evolve({ choosingVoice: true });
      }
      if (item === "stop") {
        const stopped = $.evolve({
          problem: null,
          dismissedPlaybackProblem: "",
        }).run(ControlNarrator.make({ request: NarratorRequest.clear() }));
        return $.props.canGoBack
          ? stopped.run(Router.Back.make().pipe(Command.asNoop))
          : stopped;
      }
      if (item.startsWith("speed-")) {
        const parsed = Number.parseFloat(item.slice("speed-".length));
        if (Number.isFinite(parsed)) {
          return $.evolve({ problem: null }).run(
            ControlNarrator.make({
              request: NarratorRequest.rate({ rate: parsed }),
            }),
          );
        }
      }
      return $;
    },
    ToggleVoices: ($) => $.evolve({ choosingVoice: !$.model.choosingVoice }),
    PickVoice: ($, { voice }) =>
      $.evolve({ choosingVoice: false, problem: null }).run(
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
        dismissedPlaybackProblem: "",
        followRequest: $.model.followRequest + 1,
      }).run(WatchNarrator.make({ revision: playback.revision })),
    OpenFailed: ($, { message }) =>
      $.evolve({ loading: false, problem: message }),
    Changed: ($, { playback }) => {
      if (playback.articleId === "") {
        return $.evolve({ playback });
      }
      if (
        playback.articleId !== $.props.articleId ||
        playback.revision < ($.model.playback?.revision ?? 0)
      ) {
        return $;
      }
      const moved = playback.index !== $.model.playback?.index;
      return $.evolve({
        playback,
        followRequest: moved
          ? $.model.followRequest + 1
          : $.model.followRequest,
      }).run(WatchNarrator.make({ revision: playback.revision }));
    },
    ControlFailed: ($) =>
      $.evolve({ problem: "Playback did not respond. Try again." }),
  },
  view: (h, model) => {
    const { playback } = model;
    const index = playback?.index ?? 0;
    const playing = playback?.playing === true;
    const rate = playback?.rate ?? 1;
    const ready = !model.loading && model.paragraphs.length > 0;
    const selectedVoice = playback?.voice ?? "";
    const voiceName =
      model.voices.find(({ id }) => id === selectedVoice)?.name ??
      "Device voice";
    const activePlaybackProblem =
      playback !== null &&
      playback.problem !== "" &&
      playback.problem !== model.dismissedPlaybackProblem
        ? playback.problem
        : null;
    const barProblem = ready ? (model.problem ?? activePlaybackProblem) : null;
    const seek = (next: number, play: boolean) =>
      Message.Control({
        request: NarratorRequest.seek({ index: next, play }),
      });

    return screen(h).children(
      topBar(h, {
        title: model.title === "" ? "Listen" : model.title,
        ...(h.props.canGoBack ? { back: Message.Back() } : {}),
      }),
      model.loading &&
        h.view
          .style({ paddingHorizontal: 24, paddingTop: 12 })
          .children(loading(h, "Loading…")),
      !model.loading &&
        model.problem !== null &&
        !ready &&
        h.view
          .style({ paddingHorizontal: 24, paddingTop: 12 })
          .children(problem(h, model.problem, { onPress: Message.Retry() })),
      !model.loading &&
        model.problem === null &&
        model.paragraphs.length === 0 &&
        emptyState(h, {
          symbol: "headphones",
          title: "This article has no text to read aloud.",
        }),
      ready &&
        VirtualList(h, {
          props: {
            keys: model.paragraphs.map((_, item) => String(item)),
            itemSize: 120,
            scrollTo: {
              target: { _tag: "Index", index },
              align: "center",
              behavior: "smooth",
              id: model.followRequest,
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
                        marginVertical: 2,
                        paddingHorizontal: 12,
                        paddingVertical: 10,
                        borderRadius: 8,
                        backgroundColor:
                          item === index ? theme.lit : "transparent",
                      })
                      .children(
                        h.text
                          .style({
                            fontFamily: serif,
                            color: theme.ink,
                            fontSize: 18,
                            lineHeight: 28,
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
            paddingHorizontal: 16,
            paddingTop: 8,
            paddingBottom: 10,
            backgroundColor: theme.page,
          })
          .children(
            h.view
              .style({
                paddingLeft: 16,
                paddingRight: 4,
                paddingVertical: 6,
                gap: 4,
                borderRadius: 10,
                backgroundColor: theme.surface,
                borderWidth: 1,
                borderColor: theme.rule,
              })
              .children(
                barProblem !== null &&
                  h.view
                    .style({
                      flexDirection: "row",
                      alignItems: "flex-start",
                      gap: 8,
                      paddingTop: 6,
                      paddingRight: 4,
                    })
                    .children(
                      h.view.style({ flex: 1 }).children(
                        problem(h, barProblem, {
                          onPress: Message.Control({
                            request: NarratorRequest.play(),
                          }),
                        }),
                      ),
                      Pressable(h, {
                        props: { pressedStyle: { opacity: 0.55 } },
                        onPress: Message.DismissProblem(),
                      })
                        .prop("accessible", true)
                        .prop("role", "button")
                        .prop("accessibilityLabel", "Dismiss")
                        .style({
                          width: 44,
                          height: 44,
                          alignItems: "center",
                          justifyContent: "center",
                        })
                        .children(
                          symbol(h, "xmark", { size: 15, color: theme.muted }),
                        ),
                    ),
                h.view
                  .style({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 0,
                  })
                  .children(
                    Pressable(h, {
                      props: { pressedStyle: { opacity: 0.6 } },
                      onPress: Message.FollowAlong(),
                    })
                      .prop("accessible", true)
                      .prop("role", "button")
                      .prop(
                        "accessibilityLabel",
                        `${model.title}, ${voiceName}, paragraph ${index + 1} of ${model.paragraphs.length}`,
                      )
                      .style({
                        flex: 1,
                        minHeight: 44,
                        justifyContent: "center",
                        paddingRight: 6,
                      })
                      .children(
                        text(h, model.title, type.headline, theme.ink).prop(
                          "numberOfLines",
                          1,
                        ),
                        text(
                          h,
                          `${playing ? "" : "Paused · "}${voiceName} · ¶${index + 1} of ${model.paragraphs.length}`,
                          type.caption,
                          theme.muted,
                        ).prop("numberOfLines", 1),
                      ),
                    Pressable(h, {
                      props: {
                        disabled: index === 0,
                        pressedStyle: { opacity: 0.55 },
                      },
                      onPress: seek(Math.max(0, index - 1), false),
                    })
                      .prop("accessible", true)
                      .prop("role", "button")
                      .prop("accessibilityLabel", "Previous paragraph")
                      .style({
                        width: 44,
                        height: 48,
                        alignItems: "center",
                        justifyContent: "center",
                      })
                      .children(
                        symbol(h, "backward.end.fill", {
                          size: 17,
                          color: index === 0 ? theme.muted : theme.ink,
                        }),
                      ),
                    Pressable(h, {
                      props: { pressedStyle: { opacity: 0.55 } },
                      onPress: Message.Control({
                        request: playing
                          ? NarratorRequest.pause()
                          : NarratorRequest.play(),
                      }),
                    })
                      .prop("accessible", true)
                      .prop("role", "button")
                      .prop("accessibilityLabel", playing ? "Pause" : "Play")
                      .style({
                        width: 44,
                        height: 48,
                        alignItems: "center",
                        justifyContent: "center",
                      })
                      .children(
                        symbol(h, playing ? "pause.fill" : "play.fill", {
                          size: 19,
                          color: theme.ink,
                        }),
                      ),
                    Pressable(h, {
                      props: {
                        disabled: index >= model.paragraphs.length - 1,
                        pressedStyle: { opacity: 0.55 },
                      },
                      onPress: seek(index + 1, false),
                    })
                      .prop("accessible", true)
                      .prop("role", "button")
                      .prop("accessibilityLabel", "Next paragraph")
                      .style({
                        width: 44,
                        height: 48,
                        alignItems: "center",
                        justifyContent: "center",
                      })
                      .children(
                        symbol(h, "forward.end.fill", {
                          size: 17,
                          color:
                            index >= model.paragraphs.length - 1
                              ? theme.muted
                              : theme.ink,
                        }),
                      ),
                    nativeButtons(h, {
                      id: "player-menu",
                      look: "text",
                      items: [
                        {
                          id: "more",
                          symbol: "ellipsis",
                          label: "More listening options",
                          menu: [
                            {
                              items: [
                                {
                                  id: "follow",
                                  title: "Follow along",
                                  symbol:
                                    "text.line.first.and.arrowtriangle.forward",
                                },
                                {
                                  id: "voice",
                                  title: `Voice: ${selectedVoice === "" ? "Automatic" : voiceName}`,
                                  symbol: "waveform",
                                },
                              ],
                            },
                            {
                              title: "Speed from next paragraph",
                              items: speeds.map((speed) => ({
                                id: `speed-${speed}`,
                                title: `${speed}×`,
                                checked: Math.abs(rate - speed) < 0.01,
                              })),
                            },
                            {
                              items: [
                                {
                                  id: "stop",
                                  title: "Stop listening",
                                  symbol: "stop.fill",
                                  destructive: true,
                                },
                              ],
                            },
                          ],
                        },
                      ],
                      onSelect: (item) => Message.MenuChosen({ item }),
                    }),
                  ),
              ),
          ),
      ready &&
        model.choosingVoice &&
        Modal(h, {
          presentationStyle: "pageSheet",
          animationType: "slide",
          allowSwipeDismissal: true,
          onRequestClose: Message.ToggleVoices(),
        }).children(
          h.view.style({ flex: 1, backgroundColor: theme.page }).children(
            h.view.style({
              alignSelf: "center",
              marginTop: 6,
              width: 36,
              height: 5,
              borderRadius: 3,
              backgroundColor: theme.rule,
            }),
            h.view
              .style({
                minHeight: 60,
                paddingHorizontal: 16,
                flexDirection: "row",
                alignItems: "center",
              })
              .children(
                h.view.style({ width: 72 }),
                h.view
                  .style({ flex: 1, alignItems: "center" })
                  .children(title(h, "Voice", type.headline)),
                h.view.style({ width: 72, alignItems: "flex-end" }).children(
                  nativeButtons(h, {
                    id: "sheet-done",
                    items: [{ id: "done", title: "Done", label: "Done" }],
                    onPress: () => Message.ToggleVoices(),
                  }),
                ),
              ),
            screenScroll(h, { gap: 16 }).children(
              h.view.style({ gap: 8 }).children(
                h.view
                  .style({
                    backgroundColor: theme.surface,
                    borderRadius: 26,
                    overflow: "hidden",
                  })
                  .children(
                    Pressable(h, {
                      props: { pressedStyle: { backgroundColor: theme.lit } },
                      onPress: Message.PickVoice({ voice: "" }),
                    })
                      .key("automatic")
                      .prop("accessible", true)
                      .prop("role", "radio")
                      .prop(
                        "accessibilityLabel",
                        "Automatic, The best installed voice for this article",
                      )
                      .prop("accessibilityState", {
                        selected: selectedVoice === "",
                      })
                      .style({
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 12,
                        minHeight: 52,
                        paddingHorizontal: 16,
                        paddingVertical: 12,
                        borderBottomWidth: model.voices.length > 0 ? 1 : 0,
                        borderColor: theme.separator,
                      })
                      .children(
                        symbol(
                          h,
                          selectedVoice === ""
                            ? "checkmark.circle.fill"
                            : "circle",
                          {
                            size: 20,
                            color:
                              selectedVoice === "" ? theme.ink : theme.muted,
                          },
                        ),
                        h.view.style({ flex: 1, gap: 2 }).children(
                          text(
                            h,
                            "Automatic",
                            {
                              ...type.body,
                              fontWeight: selectedVoice === "" ? "600" : "400",
                            },
                            theme.ink,
                          ),
                          text(
                            h,
                            "The best installed voice for this article",
                            type.footnote,
                            theme.muted,
                          ),
                        ),
                      ),
                    ...model.voices.map((voice, at) => {
                      const chosen = voice.id === selectedVoice;
                      const last = at === model.voices.length - 1;
                      return Pressable(h, {
                        props: { pressedStyle: { backgroundColor: theme.lit } },
                        onPress: Message.PickVoice({ voice: voice.id }),
                      })
                        .key(voice.id)
                        .prop("accessible", true)
                        .prop("role", "radio")
                        .prop(
                          "accessibilityLabel",
                          `${voice.name}, ${voice.detail}`,
                        )
                        .prop("accessibilityState", { selected: chosen })
                        .style({
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 12,
                          minHeight: 52,
                          paddingHorizontal: 16,
                          paddingVertical: 12,
                          borderBottomWidth: last ? 0 : 1,
                          borderColor: theme.separator,
                        })
                        .children(
                          symbol(
                            h,
                            chosen ? "checkmark.circle.fill" : "circle",
                            {
                              size: 20,
                              color: chosen ? theme.ink : theme.muted,
                            },
                          ),
                          h.view.style({ flex: 1, gap: 2 }).children(
                            text(
                              h,
                              voice.name,
                              {
                                ...type.body,
                                fontWeight: chosen ? "600" : "400",
                              },
                              theme.ink,
                            ),
                            text(h, voice.detail, type.footnote, theme.muted),
                          ),
                        );
                    }),
                  ),
                text(
                  h,
                  "Device voices work offline.",
                  { ...type.footnote, paddingHorizontal: 16 },
                  theme.muted,
                ),
              ),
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
