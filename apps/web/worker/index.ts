import handler from "vinext/server/fetch-handler";
import { serveLargeAsset } from "./large-assets";

export default {
  ...handler,
  async fetch(
    request: Request,
    env: Parameters<typeof handler.fetch>[1],
    ctx: Parameters<typeof handler.fetch>[2],
  ) {
    if (env?.ASSETS) {
      const asset = await serveLargeAsset(request, env.ASSETS);
      if (asset) return asset;
    }
    return handler.fetch(request, env, ctx);
  },
};
