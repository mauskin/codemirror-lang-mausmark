#import <WebKit/WebKit.h>

// Private WebKit interfaces, used only on this benchmark's own WKWebView.
@interface NSObject (LocalInspector)
@property(readonly) id _inspector;
@property(readonly) WKWebView *inspectorWebView;
@property(readonly) WKWebView *extensionHostWebView;
-(void)connect;
@end

static WKWebView *page, *frontend;
static NSWindow *window;
static BOOL timing;

static void after(double seconds, dispatch_block_t block) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, seconds * NSEC_PER_SEC), dispatch_get_main_queue(), block);
}

static void fail(NSString *reason) {
    NSLog(@"%@", reason);
    exit(1);
}

static void evaluate(WKWebView *view, NSString *script, void (^next)(id)) {
    [view evaluateJavaScript:script completionHandler:^(id value, NSError *error) {
        if (error) fail(error.description);
        next(value);
    }];
}

static void exportRecording(void) {
    evaluate(frontend, @"tm.isCapturing() ? null : JSON.stringify({recording:tm.activeRecording.exportData()})", ^(id result) {
        if ([result isKindOfClass:NSString.class]) {
            printf("%s\n", [result UTF8String]);
            exit(0);
        }
        after(0.1, ^{ exportRecording(); });
    });
}

static void replay(void) {
    after(90, ^{ fail(@"Timed out waiting for WebKit replay"); });
    NSString *script = @"document.querySelector('button').click();"
        "if (!window.memoryReplay) throw Error('Replay unavailable');"
        "return JSON.stringify(await window.memoryReplay) || true;";
    [page callAsyncJavaScript:script arguments:@{} inFrame:nil inContentWorld:WKContentWorld.pageWorld
        completionHandler:^(id result, NSError *error) {
            if (error) fail(error.description);
            if (timing) {
                if (![result isKindOfClass:NSString.class]) fail(@"No timing data");
                printf("%s\n", [result UTF8String]);
                exit(0);
            }
            evaluate(frontend, @"tm.stopCapturing(); true", ^(id value) {
                after(0.5, ^{ exportRecording(); });
            });
        }];
}

static void startInspector(void) {
    id inspector = page._inspector;
    frontend = [inspector respondsToSelector:@selector(inspectorWebView)] ?
        [inspector inspectorWebView] : [inspector extensionHostWebView];
    if (!frontend || frontend.loading) {
        after(0.2, ^{ startInspector(); });
        return;
    }
    // RenderingFrame also activates the Timeline agent that reports console.timeStamp.
    NSString *setup = @"window.tm = WI.timelineManager;"
        "const {Script, RenderingFrame, Memory} = WI.TimelineRecord.Type;"
        "const types = [Script, RenderingFrame, Memory];"
        "tm.enabledTimelineTypes = types;"
        "const a = tm.activeRecording;"
        "if (a) {"
        "  for (const i of [...a.instruments]) a.removeInstrument(i);"
        "  for (const t of types) a.addInstrument(WI.Instrument.createForTimelineType(t));"
        "}"
        "tm.startCapturing(true); true";
    evaluate(frontend, setup, ^(id value) { after(1, ^{ replay(); }); });
}

static void connectInspector(void) {
    if (page.loading) {
        after(0.2, ^{ connectInspector(); });
        return;
    }
    if (timing) {
        NSString *ready = @"if (document.hidden) await new Promise(resolve => {"
            "  document.addEventListener('visibilitychange', function visible() {"
            "    if (document.hidden) return;"
            "    document.removeEventListener('visibilitychange', visible); resolve();"
            "  });"
            "}); return true;";
        [page callAsyncJavaScript:ready arguments:@{} inFrame:nil inContentWorld:WKContentWorld.pageWorld
            completionHandler:^(id result, NSError *error) {
                if (error) fail(error.description);
                replay();
            }];
        return;
    }
    if (![page respondsToSelector:@selector(_inspector)]) fail(@"WebKit inspector unavailable");
    [page._inspector connect];
    after(2, ^{ startInspector(); });
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 5) fail(@"Expected port, size, trial and mode");
        timing = strcmp(argv[4], "response") == 0;
        [NSApplication sharedApplication];
        NSRect rect = NSMakeRect(0, 0, 756, 385);
        window = [[NSWindow alloc] initWithContentRect:rect styleMask:NSWindowStyleMaskTitled
            backing:NSBackingStoreBuffered defer:NO];
        WKWebViewConfiguration *config = [WKWebViewConfiguration new];
        config.websiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
        if (!timing) [config.preferences setValue:@YES forKey:@"developerExtrasEnabled"];
        page = [[WKWebView alloc] initWithFrame:rect configuration:config];
        page.inspectable = !timing;
        window.contentView = page;
        [window orderFrontRegardless];
        NSString *url = [NSString stringWithFormat:@"http://127.0.0.1:%d/memory?size=%d&trial=%d&mode=%s",
            atoi(argv[1]), atoi(argv[2]), atoi(argv[3]), argv[4]];
        [page loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:url]]];
        after(1, ^{ connectInspector(); });
        if (!timing) after(90, ^{ fail(@"Timed out waiting for WebKit recording"); });
        [NSApp run];
    }
}
