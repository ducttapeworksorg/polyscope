# IBM MQ is read through its REST API, not the native client

Polyscope reaches IBM MQ only through the queue manager's mqweb server: the administrative REST API to list Queues and their depths, and the messaging REST API (MQ 9.1.3 and later) to Peek them. The native `ibmmq` client would read binary payloads, Follow topics and reach queue managers that don't run mqweb, but it's a native add-on that needs IBM's C client installed and has no build for Intel Macs or Linux on ARM. Every Source Type works the same in the desktop app and the Extension Copy, whose one `.vsix` serves every platform with no native add-ons, and we kept it that way rather than make MQ a desktop-only, per-platform exception.

## Consequences

An MQ Message Source needs mqweb running and a user in its read-only roles. Only text payloads (MQSTR, JMS TextMessage) can be shown; any other Message shows only what mqweb lists of it (its ID, format and correlation ID) and says its payload can't be read. mqweb doesn't tell when a Message was put, so none shows a time, and it tells a Message's size only by sending its payload, so sizes and previews are read just for the Messages in view. MQ topics can't be Followed. The native client may be added later, as an option, if users hit these limits.
