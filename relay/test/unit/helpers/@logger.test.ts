// test/logger.spec.ts
import { createLogger, format, transports} from 'winston';
import stream from 'stream';
import { describe, expect, it } from "vitest";

class TestTransport extends stream.Writable {
  logs: string[] = [];

  _write(chunk: any, encoding: string, callback: Function) {
    this.logs.push(chunk.toString());
    callback();
  }
}

describe('Logger Module', () => {
  it('should log messages with the correct format', async () => {
    const testTransport = new TestTransport();
    const testLogger = createLogger({
      format: format.combine(
        format.json(),
        format.printf(({ level, message, error }) => {
          return JSON.stringify({ message, level, severity: level, error });
        })
      ),
      transports: [
        new transports.Stream({ stream: testTransport })
      ]
    });

    testLogger.info('Test message', { error: null });

    await new Promise((resolve) => setTimeout(resolve, 50));

    const loggedMessage = testTransport.logs[0];
    const parsedMessage = JSON.parse(loggedMessage);

    expect(parsedMessage).toHaveProperty('message', 'Test message');
    expect(parsedMessage).toHaveProperty('level', 'info');
    expect(parsedMessage).toHaveProperty('severity', 'info');
    expect(parsedMessage).toHaveProperty('error', null);
  });
});
