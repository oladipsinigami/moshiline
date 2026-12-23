import readline from 'node:readline';
import WebSocket from 'ws';

const url = process.env.SIM_WS_URL ?? 'ws://localhost:8080/ws';
const callerId = process.env.SIM_CALLER_ID ?? 'sim:cli-user';

console.log(`Connecting to ${url} as ${callerId}...`);
console.log('Commands: digits 1-9/*/0/# send DTMF | "quit" exits | anything else sends spoken prompt.\n');

const ws = new WebSocket(url);

ws.on('open', () => {
  ws.send(
    JSON.stringify({
      type: 'setup',
      sessionId: `VX_CLI_${Date.now()}`,
      callSid: `CA_CLI_${Date.now()}`,
      from: callerId,
      to: '+15550000000',
      direction: 'inbound',
      customParameters: { userPhone: callerId },
    }),
  );

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.setPrompt('\nYou> ');
  rl.prompt();

  rl.on('line', (line) => {
    const input = line.trim();
    if (!input) {
      rl.prompt();
      return;
    }
    if (input === 'quit' || input === 'exit') {
      ws.close();
      rl.close();
      return;
    }
    if (/^[0-9*#]$/.test(input)) {
      ws.send(JSON.stringify({ type: 'dtmf', digit: input }));
    } else {
      ws.send(JSON.stringify({ type: 'prompt', voicePrompt: input, lang: 'en-US', last: true }));
    }
    rl.prompt();
  });
});

let currentLang = 'target';
ws.on('message', (raw) => {
  const msg = JSON.parse(raw.toString()) as {
    type: string;
    token?: string;
    last?: boolean;
    lang?: string;
    session?: { ttsLanguage?: string; transcriptionLanguage?: string };
    handoffData?: string;
  };
  if (msg.type === 'config') {
    console.log(
      `\n[CONFIG] tts=${msg.session?.ttsLanguage} stt=${msg.session?.transcriptionLanguage}`,
    );
  } else if (msg.type === 'text') {
    if (msg.token) {
      if (msg.lang && msg.lang !== currentLang) {
        currentLang = msg.lang;
        process.stdout.write(`\n[${msg.lang}] `);
      }
      process.stdout.write(msg.token);
    }
    if (msg.last) {
      currentLang = 'target';
      process.stdout.write('\n');
    }
  } else if (msg.type === 'end') {
    console.log(`\n[END] ${msg.handoffData}`);
    ws.close();
  }
});

ws.on('close', () => {
  console.log('\nSession closed.');
  process.exit(0);
});
