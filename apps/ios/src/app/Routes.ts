import { Route } from "effect/ui";

export const AppRoute = Route.union({
  Runtime: Route.make("/"),
  Build: Route.make("/build"),
  Server: Route.make("/server"),
  SignIn: Route.make("/sign-in"),
  GuestLibrary: Route.make("/library"),
  GuestReader: Route.make("/reader"),
});
