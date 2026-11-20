# Phone app 

These are the features that must be supported for the phone app:

- Calls (Hands-Free Profile): from the system, the user should be able to see the calls that are arriving, answer or refuse (@this_image1). During the call, the user should be able to close it, mute the microphone (@this_image2)
- Multiple calls: the system must manage waiting, swap between calls and merged calls. 
- Keypad: by clicking a button, it should recall a keypad that can be used during the call (@this_image3)
- Contact list: local download of contacts when the connection is established. Cache it for every phone connected, when the connection is established only check for the number of contacts in the phone vs in cache. Only download the new contacts when there's new (if it's a stupid thing, just tell me). The contact list should support: 
    * Rapid search with a virtual keyboard on the screen
    * Recent calls 
    * Favorites
- Auto-reconnection when system is started, automatically reconnect the latest device connected if available.
- With a button (make a virtual in the debug menu, doesn't matter which steering button it will be, the feature should be ready. I will build later an adapter for the steering wheel buttons) recall the voice assistant

## Technicals

- Support for Wideband Speech (16kHZ, HD voice). 
- Noice reduction (that can be implemented with PipeWire filters in the Linux config, so probably no need to worry about this aspect in the code of the system).

The backend should be organized in a modular way, the interface should be easy to use for the frontend and, one change in the backend, must not change the way the frontend has to interact with the phone. Simple interface, deep module.

# Frontend

- In the top bar there should be the status of the phone (@connected, @not_connected)


## To-Do

[] @this_image1 is the pill of the incoming call
[] @this_image2 is the pill of the current call
[] @this_image3 is the pill where the keypad opens
