# Solace's messaging client is supplied by the user

Peeking a Solace Queue's payloads and Following a topic need Solace's JavaScript client, `solclientjs`, whose licence doesn't let Polyscope bundle it in the app or the `.vsix`. Polyscope lists Queues and their depths through SEMP v2, which needs no client, when the Source has a SEMP login; without one, the user names the Queues, which show no depth. For everything else it loads `solclientjs` from a copy the user points it at. We chose this over showing only what SEMP can (Message metadata without payloads), which would leave a Solace viewer unable to show what's in a Message, and we're asking Solace for terms to bundle it meanwhile.

## Consequences

Without a `solclientjs`, a Solace Message Source can list Queues and depths through SEMP but can't open a Message or Follow a Topic Subscription, and says what to install; without either, it can't be added. Polyscope loads code it didn't ship, so it checks it's `solclientjs` and which version before using it, and the docs say how to get it. The client can't use a proxy, so its connection is always direct, unlike every other a Source makes (ADR 0009). A build check fails if the library is ever in a bundle. If Solace grants bundling terms, the user-supplied copy becomes an override.
