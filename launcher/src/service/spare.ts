// The second service of the launcher. It runs the same helper as the first one, waits until that one is gone and takes
// over, because a Tizen 10 TV ends its background services every now and then.
declare const require: (name: "./index") => typeof import("./index");

const helper = require("./index");
helper.runAsSpare();

export const onStart = helper.onStart;
export const onRequest = helper.onRequest;
export const onExit = helper.onExit;
