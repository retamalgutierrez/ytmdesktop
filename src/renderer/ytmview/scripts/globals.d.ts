export {}

declare global {
    interface Window {
        __YTMD_HOOK__: {
            dial: typeof import("./dial").dial,
            ytmPlayerController: any,
            ytmStateStore: any
        }
    }
}
