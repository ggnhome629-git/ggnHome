# SMS Service — Android SMS Gateway and OTP Viewer

The Android app supports two GGN Home OTP delivery modes, controlled from the web console. Normal SMS delivery remains the default.

## Choose OTP delivery mode
1. Open https://www.ggnhome.com/sms-service/app/manage.
2. Sign in with the SMS key.
3. Open the GGN Home tab.
4. Leave the switch off (**Send OTP as SMS**) to keep the existing delivery flow: the Android phone sends the OTP by SMS through its SIM (or the configured third-party gateway is used).
5. Enable **Show OTP in app (no SMS)** to display GGN Home login OTPs in the Android app and notification instead of sending those OTPs as SMS.
6. Keep the Android service running. Manual test SMS messages continue to use the normal SMS delivery flow in either mode.

The preview endpoint only returns OTPs while app-display mode is enabled. OTP previews expire after four minutes. Shine One Estate retains its existing SMS sending behavior.

## Build
The `.github/workflows/build-all-apks.yml` workflow builds the Android APKs and publishes `sms-service.apk` to the existing `latest-apks` GitHub Release alongside the other Android APKs.


## Battery: the service sleeps by itself (1.2.0)

Every message now arrives through the Stashr server (the websites hand their SMS to Stashr's relay, see `docs/SMS_RELAY.md` in the Stashr repo). The app no longer asks every 3 seconds:

* **Awake** (foreground service, "SMS Service running"): it keeps one request open on Stashr (`/next?wait=25`), which is answered the moment a message arrives. After 90 seconds with nothing waiting (queue empty, or the sending window is over) it stops itself.
* **Sleeping** (pill says SLEEPING, no notification, no wake lock): one alarm about once a minute makes a single short `/status` request. If something is waiting (`work: true`), or a sending window is about to open (`wakeInSec`), it starts the service again. An OTP therefore waits at most about a minute while the phone sleeps (Android may stretch an alarm to ~9 minutes in deep Doze when "Allow background running" is off, so leave that allowed).
* GGN Home's own old phone queue is only the fallback for when Stashr could not be reached; it is asked every 15 seconds while awake and once a minute while asleep.
* Stop service = fully off: no service, no alarms.
