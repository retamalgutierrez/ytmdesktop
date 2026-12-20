# Cast from the desktop player

Open a song or playlist, click **Cast** beside the volume button in the bottom bar, and choose a receiver. The button turns blue once Music connects. Click it again and choose **Stop casting** before switching the receiver off. Refresh the list if a speaker has just joined Wi-Fi.

While connected, open **Cast** to adjust the speaker from 0 to 100 or mute it without pausing playback. The slider follows volume changes reported by the receiver, including changes made with its hardware buttons. Moving the slider unmutes the speaker. The control stays disabled until the receiver reports a valid volume.

The selected receiver plays the music. The sender uses the Music session already open in the app. It hands off the current song, position and up to 100 queue entries. It does not record desktop audio, start AirPlay, or change the computer's default sound output.

## Compatibility

- **Google Cast** uses mDNS discovery and a Cast V2 connection to launch YouTube Music or YouTube and request its MDX screen ID. Support depends on the receiver's installed apps and the MDX namespace. A device can advertise Cast without supporting these apps.
- **YouTube DIAL** uses SSDP, checks for a YouTube service, and requests pairing when selected. This includes compatible smart TVs and SoundTouch speakers running a YouTube DIAL receiver. A stock SoundTouch requires that additional receiver.
- The picker searches private IPv4 networks attached to the computer. Devices on networks with multicast filtering or client isolation may be missing. The sender uses the devices' local advertisements and self-signed Cast connections. Only use it on trusted networks.
- YouTube Music controls the session through its own web player. Changes to its internal services or player layout may require updating this integration.

## Build and check

Use the Node and pnpm setup for this branch. Run from the repository root.

```sh
pnpm install --frozen-lockfile
node --test tests/cast.test.cjs
pnpm package
```

The tests simulate both receiver protocols offline. They cover device identity, local network boundaries, duplicate announcements, frame decoding, pairing, queue position and the order of stopping and disconnecting.

For a live check, play a familiar song at a low volume. Confirm the receiver starts from the expected point. Choose **Stop casting**, wait for playback to stop and refresh the list. The receiver should be available for another session.
