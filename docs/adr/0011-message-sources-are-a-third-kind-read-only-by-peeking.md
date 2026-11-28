# Message Sources are a third kind of Source, read only by Peeking

Every Source Type was either a File Source type or a Log Source type. To show the queues, topics and messages of brokers such as Solace and IBM MQ, we're adding a third kind, the Message Source, rather than making a queue a Log Stream whose lines are messages. A Message has headers and properties and a payload that may be multi-line or binary, and a queue has a depth. None of that fits a line of a log, and Log Levels, Log Entries and the Level Filter would mean nothing there. We considered reusing Log Source to keep the log viewer, Follow and the contract suite, and chose a new kind with its own contract and view, which may still reuse Follow and the editor.

Polyscope never writes to what it reads, and for a broker that means a Message is only ever Peeked: never consumed, acknowledged, removed, moved, put back or published. Watching a topic may set up only what the broker removes by itself when Polyscope disconnects (a non-durable or direct subscription), never a durable subscription, a lasting queue or stored consumer offsets. Reading a Message and putting it back isn't Peeking, since it changes the Message's redelivery count and order, and can send it to a dead-letter queue.

## Consequences

Brokers that can only read by taking a message can't be Message Source types, however popular they are: AWS SQS, Google Pub/Sub, and RabbitMQ's classic and quorum queues (its streams can be Peeked). A new `MessageSource` contract and contract suite sit beside `FileSource` and `LogSource`, and the suite checks that nothing a Message Source does leaves a Message taken or the broker changed.
