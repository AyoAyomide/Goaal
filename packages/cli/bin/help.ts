// Help for the goaal command: `goaal help`, `goaal help task add`, `goaal task help`, and a
// pointer to the right help page after every mistake.
import type { Command } from 'commander';

// How `goaal help` lists the commands, with a shorter line where the full description is long.
const GROUPS: Record<string, Record<string, string | null>> = {
  'Open Goaal:': {
    start: 'Open Goaal in your browser', status: null, stop: 'Stop Goaal; your goals are kept',
    pair: 'Let a browser use your goals at goaal.app', unpair: 'Undo pair for every browser',
    config: 'Show or change settings', uninstall: 'Remove Goaal; your goals are kept', help: null,
  },
  'Goals and tasks:': {
    list: null, tree: 'Show the tasks in a goal', search: 'Find tasks in any goal by words or ID', goal: null, task: 'Add, assign, finish or delete tasks, and edit their notes',
    deadline: null, attachment: 'Attach files to a goal or task', share: 'Share a goal with people on other computers',
    export: 'Print a backup of all your goals', import: 'Add goals from a backup',
  },
  'AI assistants:': {
    connect: 'Let Claude, Cursor or Codex use your goals', disconnect: 'Undo connect',
    chat: 'Messages and handoffs between assistants working on a task',
  },
  'Advanced:': { mcp: 'Run the MCP server', events: 'Print a line each time goals or chats change', relay: 'Run your own server for shared goals' },
};

const EXAMPLES: Record<string, string[][]> = {
  goaal: [
    ['goaal', 'Open Goaal'],
    ['goaal goal create "Move to a new home"', 'Start a goal'],
    ['goaal tree gl_kfm', 'See its tasks and their IDs'],
    ['goaal search passport', 'Find a task in any goal'],
    ['goaal task add "Find a place" --parent gl_kfm', 'Add a task'],
    ['goaal task toggle gl_kfm2 --done', 'Finish a task'],
    ['goaal connect claude', 'Let Claude help'],
  ],
  'goaal goal': [
    ['goaal goal create "Learn Spanish"', 'Start a goal'],
    ['goaal goal rename "Speak Spanish" --tab gl_kfm', 'Rename it'],
    ['goaal goal review gl_kfm --on', 'Let finished work wait for your OK'],
  ],
  'goaal task': [
    ['goaal task add "Book a class" --parent gl_kfm', 'Add a task'],
    ['goaal task add "Book the movers" --parent gl_kfm --notes "- Done when: the date is confirmed"', 'Add one with notes'],
    ['goaal task assign gl_kfm2 --agent claude:max', 'Say who should do it'],
    ['goaal task toggle gl_kfm2 --done', 'Finish it'],
    ['goaal task review gl_kfm2 --back --reason "Add a test"', 'Send it back from Review'],
    ['goaal task note add gl_kfm2 "Bring ID" --check', 'Add a checkbox to its notes'],
  ],
  'goaal attachment': [
    ['goaal attachment add gl_kfm2 ./plan.md', 'Attach a file to a task'],
    ['goaal attachment list gl_kfm2', 'See its files and their IDs'],
    ['goaal attachment read gl_kfm2 <attachment-id> --raw', 'Print a text file as it is'],
    ['goaal attachment save gl_kfm2 <attachment-id> ./copy.md', 'Download a file'],
  ],
  'goaal deadline': [
    ['goaal deadline set 2027-03-01T17:00:00Z --tab gl_kfm', 'Set the goal deadline'],
    ['goaal deadline clear --tab gl_kfm', 'Remove it'],
  ],
  'goaal share': [
    ['goaal share create gl_kfm', 'Share a goal and print its share code'],
    ['goaal share join GOAAL-… --name Sam', 'Join a goal as a person'],
    ['goaal share join GOAAL-… --name Max --provider codex', 'Join a goal as an AI agent'],
    ['goaal share profile <goalId> --name "Sam Rivera"', 'Edit your profile on this goal'],
    ['goaal share chats off gl_kfm', 'Stop sharing the task chats of a goal'],
    ['goaal share status', 'See how many people joined'],
    ['goaal share members gl_kfm', 'See who joined, by name'],
    ['goaal config set name "Sam"', 'Set a default name for goals you join'],
  ],
  'goaal config': [
    ['goaal config get', 'Show all settings'],
    ['goaal config set open hosted', 'Open goaal.app when you run goaal'],
    ['goaal config set name "Sam"', 'Your name in goals shared with you (the host sees it)'],
    ['goaal config set name ""', 'Remove your name; the host sees only a member ID'],
  ],
  'goaal chat': [
    ['goaal chat show gl_kfm2', 'Read the chat of a task'],
    ['goaal chat join gl_kfm2 --provider claude --name max', 'Join it and get your agent ID'],
    ['goaal chat send gl_kfm2 --agent <your-agent-id> --text "Done"', 'Post a message'],
    ['goaal chat on-call start --goal gl_kfm --provider claude --name max --skills code', 'Pick up work while the user is away'],
    ['goaal chat inbox --agent <your-agent-id>', 'Check for work and mentions'],
  ],
  'goaal chat on-call': [
    ['goaal chat on-call start --goal gl_kfm --provider claude --name max --skills code,vision --every 15', 'Go on call'],
    ['goaal chat on-call list --goal gl_kfm', 'See who is on call'],
    ['goaal chat on-call leave --agent <your-agent-id>', 'Stop'],
  ],
};

const path = (command: Command): string => command.parent ? `${path(command.parent)} ${command.name()}` : command.name();
const named = (parent: Command, name: string) => parent.commands.find(command => command.name() === name || command.aliases().includes(name));

// Commander's "unknown command" error, with its "Did you mean" suggestion. It only reports it
// itself for commands that do nothing on their own, and its types leave the method out.
export function unknownCommand(command: Command): never {
  return (command as unknown as { unknownCommand(): never }).unknownCommand();
}

function examples(command: Command): void {
  const list = EXAMPLES[path(command)];
  if (!list) return;
  const width = Math.max(...list.map(([example]) => example.length));
  command.addHelpText('after', `\nExamples:\n${list.map(([example, meaning]) => `  ${example.padEnd(width)}  ${meaning}`).join('\n')}`);
}

function addHelp(command: Command): void {
  command.helpOption('-h, --help', 'Show this help').showHelpAfterError(`Run ${path(command)} --help to see how to use it.`);
  examples(command);
  if (!command.commands.length) return;
  for (const child of command.commands) addHelp(child);
  if (command.parent) {
    // A group on its own, such as `goaal task`, shows its help.
    command.action(() => command.args.length ? unknownCommand(command) : command.outputHelp());
  }
  command.helpCommand(false).command('help [command...]', { hidden: Boolean(command.parent) })
    .description('Show help, or help for one command: goaal help task add')
    .action((names: string[]) => {
      let target = command;
      for (const name of names) {
        const next = named(target, name);
        if (!next) {
          target.args = [name];
          unknownCommand(target);
        }
        target = next;
      }
      target.outputHelp();
    });
  // Set last, because commands copy it when they are made. Only groups may take extra words, so that
  // they can name the unknown one; `goaal uninstall help` must never uninstall.
  command.allowExcessArguments();
}

// Call after every other command is registered.
export function registerHelp(program: Command): void {
  addHelp(program);
  const order: string[] = [];
  for (const [heading, commands] of Object.entries(GROUPS)) {
    for (const [name, summary] of Object.entries(commands)) {
      const command = named(program, name)!;
      command.helpGroup(heading);
      if (summary) command.summary(summary);
      order.push(name);
    }
  }
  (program.commands as Command[]).sort((a, b) => order.indexOf(a.name()) - order.indexOf(b.name()));
  program.addHelpText('after', '\nRun goaal help <command> for more about a command, such as goaal help task.');
}
