# Voice components

- **Wake phrase:** the "hey jarvis" model from [openWakeWord 0.5.1](https://github.com/dscripka/openWakeWord/releases/tag/v0.5.1), by David Scripka. Its pre-trained phrase models are licensed [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/), so this build is for **personal, non-commercial use**. Train or license another phrase model before selling or publicly releasing the app.
- **Speech features:** the melspectrogram and speech-embedding models from the same release, Apache 2.0. The embedding model is by Google.
- **Speech detection:** [Silero VAD](https://github.com/snakers4/silero-vad), MIT.
- **Runtime:** [ONNX Runtime 1.22.0](https://github.com/microsoft/onnxruntime), Microsoft, MIT.
- **Spoken replies:** the phone's own Android speech engine.
