# Replace the web app with a native iPhone app

Coach Jack needs notifications people can act on, a home screen widget, quick offline logging and, later, health data. A web app can't read HealthKit or offer a home screen widget, so we will build a React Native app for iPhone first and delete the web app once the coaching evaluations run without a browser. We first planned to keep it until the new app covered phase 1, but that would make every backend change support an app nobody uses. Keeping both would double the interface work, and nobody depends on the web version. The cost is an Apple Developer account, Apple's review, and coaching evaluations that no longer run through a browser. [iPhone app design](../iphone-app-design.md)

## Considered options

- **Native Swift.** The best fit for widgets, health data and iPhone controls. Android follows phase 2 and would need a second app.
- **Capacitor.** It would reuse the web screens, but we are redesigning them, and the widget would still need native code.
- **Flutter.** It draws its own controls, and we want standard iPhone ones. We would also lose the types shared with the backend.
- **React Native without Expo.** Expo can generate the Xcode and Android projects, so leaving it out gains no control. If its cloud builds or updates stop fitting, we can build on GitHub's Mac machines with Fastlane and keep the app.
