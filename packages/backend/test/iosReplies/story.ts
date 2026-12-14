import { readArticles } from "./activity";
import { askQuestions } from "./answers";
import { importBook } from "./book";
import { changeThings, keepBusy, leave } from "./changes";
import { sampleAccount } from "./harness";
import { addArticles, followFeeds, indexLibrary, openAccount } from "./library";
import { admitPeople, connectServices } from "./people";
import { openScreens } from "./screens";
import { studyScripture } from "./scripture";

export async function sampleReplies(
  modules: Record<string, () => Promise<unknown>>,
) {
  const account = await sampleAccount(modules);
  await openAccount(account);
  const feeds = await followFeeds(account);
  const library = await addArticles(account, feeds);
  const read = await readArticles(account, library);
  const book = await importBook(account, library.tide[1]);
  const bible = await studyScripture(account);
  const guest = await admitPeople(account);
  await indexLibrary(account);
  await askQuestions(account, library, read.text);
  await connectServices(account);
  const sample = { feeds, library, book, bible };
  await keepBusy(account, sample);
  const opened = await openScreens(account, sample);
  await changeThings(account, sample, read, opened);
  await leave(account, guest);
  return account.replies;
}
