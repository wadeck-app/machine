// Every test file: the queue SDK sends, starts and reports nothing (MAP-TEST-SAFETY). A test of the queue adapter unsets it on purpose and talks to a fake daemon.
process.env.QUEUE_SDK_OFF = '1';
