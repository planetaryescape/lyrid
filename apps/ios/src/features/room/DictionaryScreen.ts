import { Native } from "@effect/ui-native";
import { Pressable } from "@effect/ui-native/kit";
import { Effect, Layer, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi, AccountStatus } from "../../account/AccountApi";
import { DictionaryLookupSheet } from "../../dictionary/DictionaryLookupSheet";
import { AppRoute } from "../../app/Routes";
import {
  emptyState,
  hairline,
  quietButton,
  screenScroll,
  symbol,
  tabBarClearance,
  text,
  textButton,
  title,
  topBar,
  edgeScreen,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import { formatTimestampDate } from "./roomHelpers";

const DeviceEntry = Schema.Struct({
  id: Schema.String,
  storyId: Schema.String,
  storyTitle: Schema.String,
  word: Schema.String,
  sense: Schema.String,
  sentence: Schema.String,
  dateMs: Schema.Finite,
});

const Message = UiSchema.TaggedEnum({
  Back: {},
  OpenReadingRoom: {},
  OpenSignIn: {},
  OpenServer: {},
  OpenStory: { storyId: Schema.String },
  AccountState: { status: AccountStatus },
  QueryChanged: { text: Schema.String },
  ClearQuery: {},
  OpenLookup: {},
  CloseLookup: {},
});

class StartAccount extends Command.Service<StartAccount>()(
  "DeviceDictionary.start",
  {
    success: Message.cases.AccountState,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        Effect.map(api.start, (status) => Message.AccountState({ status })),
    ),
  );
}

function matchingEntries(
  entries: ReadonlyArray<typeof DeviceEntry.Type>,
  query: string,
): ReadonlyArray<typeof DeviceEntry.Type> {
  const term = query.trim().toLowerCase();
  const filtered =
    term.length === 0
      ? entries
      : entries.filter(
          (entry) =>
            entry.word.toLowerCase().includes(term) ||
            entry.sense.toLowerCase().includes(term) ||
            entry.sentence.toLowerCase().includes(term) ||
            entry.storyTitle.toLowerCase().includes(term),
        );
  return [...filtered].sort((a, b) => {
    const order = a.word.localeCompare(b.word, undefined, {
      sensitivity: "base",
    });
    return order !== 0 ? order : b.dateMs - a.dateMs;
  });
}

const DictionaryView = Native.component({
  name: "DictionaryView",
  props: Schema.Struct({ canGoBack: Schema.Boolean }),
  model: Schema.Struct({
    status: Schema.NullOr(AccountStatus),
    query: Schema.String,
    entries: Schema.Array(DeviceEntry),
    lookupOpen: Schema.Boolean,
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      status: null,
      query: "",
      entries: [],
      lookupOpen: false,
    }).run(StartAccount.make({})),
  update: {
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
    OpenReadingRoom: ($) =>
      $.run(Router.push(AppRoute, AppRoute.ReadingRoom()).pipe(Command.asNoop)),
    OpenSignIn: ($) =>
      $.run(Router.push(AppRoute, AppRoute.SignIn()).pipe(Command.asNoop)),
    OpenServer: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Server()).pipe(Command.asNoop)),
    OpenStory: ($) =>
      $.run(
        Router.push(AppRoute, AppRoute.GuestLibrary()).pipe(Command.asNoop),
      ),
    AccountState: ($, { status }) => $.evolve({ status }),
    QueryChanged: ($, { text: query }) => $.evolve({ query }),
    ClearQuery: ($) => $.evolve({ query: "" }),
    OpenLookup: ($) => $.evolve({ lookupOpen: true }),
    CloseLookup: ($) => $.evolve({ lookupOpen: false }),
  },
  view: (h, model) => {
    const entries = matchingEntries(model.entries, model.query);
    const groups = new Map<string, Array<typeof DeviceEntry.Type>>();
    for (const item of entries) {
      const letter = (item.word[0] ?? "#").toUpperCase();
      const bucket = groups.get(letter) ?? [];
      bucket.push(item);
      groups.set(letter, bucket);
    }
    const letters = Array.from(groups.keys()).sort((a, b) =>
      a.localeCompare(b),
    );
    const trimmed = model.query.trim();

    const accountAction = () => {
      if (model.status === null) return false;
      if (model.status === "signed_out") {
        return quietButton(h, {
          label: "Sign in",
          onPress: Message.OpenSignIn(),
        });
      }
      return model.status === "no_server"
        ? quietButton(h, {
            label: "Connect your account",
            onPress: Message.OpenServer(),
          })
        : quietButton(h, {
            label: "Open your reading room",
            onPress: Message.OpenReadingRoom(),
          });
    };
    return edgeScreen(h).children(
      topBar(h, {
        title: "Device dictionary",
        ...(h.props.canGoBack ? { back: Message.Back() } : {}),
        trailing: [
          {
            id: "dictionary-menu",
            symbol: "ellipsis",
            label: "More",
            menu: [
              {
                items: [
                  {
                    id: "lookup",
                    title: "Look up a word",
                    symbol: "magnifyingglass",
                  },
                ],
              },
            ],
          },
        ],
        onSelect: (item) =>
          item === "lookup" ? Message.OpenLookup() : undefined,
      }),
      h.view.style({ paddingHorizontal: 16, paddingBottom: 8 }).children(
        h.view
          .style({
            backgroundColor: theme.chip,
            borderWidth: 1,
            borderColor: theme.rule,
            borderRadius: 23,
            paddingHorizontal: 14,
            minHeight: 46,
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
          })
          .children(
            symbol(h, "magnifyingglass", { size: 17, color: theme.muted }),
            h.input
              .key("device-dictionary-search")
              .prop("testID", "device-dictionary-search")
              .prop("value", model.query)
              .prop("placeholder", "Word, meaning or article")
              .prop("placeholderTextColor", theme.muted)
              .prop("accessibilityLabel", "Word, meaning or article")
              .prop("autoCapitalize", "none")
              .prop("autoCorrect", false)
              .prop("returnKeyType", "search")
              .on("input", ({ value }) => Message.QueryChanged({ text: value }))
              .style({
                flex: 1,
                minHeight: 44,
                color: theme.ink,
                fontSize: 17,
              }),
            model.query.length > 0 &&
              textButton(h, { label: "Clear", onPress: Message.ClearQuery() }),
          ),
      ),
      entries.length === 0
        ? h.view
            .style({
              flex: 1,
              justifyContent: "center",
              alignItems: "center",
              paddingHorizontal: 24,
              paddingBottom: tabBarClearance,
              gap: 12,
            })
            .children(
              trimmed.length === 0
                ? h.view.style({ alignItems: "center", gap: 12 }).children(
                    symbol(h, "character.book.closed", {
                      size: 40,
                      color: theme.muted,
                    }),
                    title(h, "No words yet", {
                      ...type.title2,
                      textAlign: "center",
                    }),
                    text(
                      h,
                      "Select a word in a downloaded article, then choose Define. Words from your account are in your reading room.",
                      { ...type.subheadline, textAlign: "center" },
                      theme.muted,
                    ),
                    h.view
                      .style({
                        paddingTop: 6,
                        minHeight: 52,
                        justifyContent: "center",
                      })
                      .children(accountAction()),
                  )
                : emptyState(h, {
                    symbol: "magnifyingglass",
                    title: `No results for “${trimmed}”`,
                    detail: "Check the spelling, or try other words.",
                  }),
            )
        : screenScroll(h, { gap: 16 }).children(
            ...letters.map((letter) =>
              h.view
                .key(`letter-${letter}`)
                .style({ gap: 8 })
                .children(
                  title(h, letter, type.headline),
                  ...(groups.get(letter) ?? []).map((item) =>
                    h.view.key(item.id).children(
                      Pressable(h, {
                        props: { pressedStyle: { opacity: 0.65 } },
                        onPress: Message.OpenStory({ storyId: item.storyId }),
                      })
                        .prop("accessible", true)
                        .prop("role", "button")
                        .prop(
                          "accessibilityLabel",
                          `${item.word}, ${item.sense}`,
                        )
                        .style({ gap: 8, paddingVertical: 10 })
                        .children(
                          text(
                            h,
                            item.word,
                            {
                              fontFamily: serif,
                              fontSize: 22,
                              fontWeight: "700",
                            },
                            theme.ink,
                          ),
                          text(h, item.sense, type.body, theme.ink),
                          text(
                            h,
                            item.sentence,
                            {
                              fontFamily: serif,
                              fontSize: 17,
                              lineHeight: 23,
                              fontStyle: "italic",
                            },
                            theme.ink,
                          ),
                          text(
                            h,
                            item.storyTitle,
                            type.subheadline,
                            theme.muted,
                          ),
                          text(
                            h,
                            formatTimestampDate(item.dateMs),
                            type.caption,
                            theme.muted,
                          ),
                        ),
                      hairline(h),
                    ),
                  ),
                ),
            ),
          ),
      model.lookupOpen &&
        DictionaryLookupSheet(h, {
          key: "device-dictionary-lookup",
          props: { canSave: false },
          onEmit: () => Message.CloseLookup(),
        }),
    );
  },
});

export const DictionaryScreen = Component.provide(
  DictionaryView,
  Layer.mergeAll(StartAccount.layer),
);
