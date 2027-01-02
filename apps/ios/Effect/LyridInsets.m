#import <React/RCTBridgeModule.h>
#import <React/RCTUtils.h>
#import <UIKit/UIKit.h>

@interface LyridInsets : NSObject <RCTBridgeModule>
@end

@implementation LyridInsets

RCT_EXPORT_MODULE()

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(insets)
{
  __block UIEdgeInsets insets = UIEdgeInsetsZero;
  RCTUnsafeExecuteOnMainQueueSync(^{
    for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
      if (![scene isKindOfClass:UIWindowScene.class]) continue;
      UIWindowScene *windowScene = (UIWindowScene *)scene;
      if (windowScene.activationState != UISceneActivationStateForegroundActive &&
          windowScene.activationState != UISceneActivationStateForegroundInactive) continue;
      UIWindow *window = windowScene.keyWindow ?: windowScene.windows.firstObject;
      if (window == nil) continue;
      insets = window.safeAreaInsets;
      break;
    }
  });
  return @{
    @"top": @(insets.top),
    @"left": @(insets.left),
    @"bottom": @(insets.bottom),
    @"right": @(insets.right)
  };
}

@end
