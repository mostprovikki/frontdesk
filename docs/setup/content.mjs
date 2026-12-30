// The setup guide, once. scripts/guide.mjs writes it as SETUP.md (for an agent, and for GitHub) and
// as setup.html (for a person). Change it here, then run: node scripts/guide.mjs
// Text may hold `code`, **bold** and [a link](https://...). who: 'you' = only the person may do it;
// 'agent' = an agent can do it too.
const REPO = 'mostprovikki';

export default {
  title: 'Set up Frontdesk',
  lead: 'Frontdesk tells your iPhone when a Claude Code session on your Mac needs you, and carries your answer back.',

  warning: {
    title: 'Read this first',
    intro: 'Frontdesk connects your phone to a program that runs commands on your Mac. Know this before you install anything. Only want a look? Ask your host for the demo: it is the phone page with made-up sessions, and you install nothing.',
    risks: [
      ['A tap runs commands on your Mac', 'Allow on the phone runs that command, as you. A reply you type is typed into the session, and a session that does not ask first can act on it at once.'],
      ['Your unlocked phone is a key', 'Whoever holds it can answer for you. Use a passcode and Face ID. If the phone is lost, run `node bin/frontdesk.mjs pair --reset` on the Mac at once.'],
      ['Your session text leaves the Mac', 'Questions, commands and the last message of a session go to your phone through a small server, called the relay. They are sealed: the relay cannot read them. Whoever runs it can still see when you are active and your internet address, and can switch it off.'],
      ['Your host could act as you', 'The phone page opens your messages and sends your answers, and your host puts it up. Each update also runs code from your host\'s repo on your Mac. A bad host, or someone in their account, could read your sessions or run commands. Use the invite only of someone you would let work on your Mac. Otherwise host the relay and the page yourself, from your own copy of the code.'],
      ['It keeps running', 'Frontdesk starts by itself at every login, until you take it off.'],
      ['It is a personal project', 'There is no warranty and no support desk. On a work Mac, or with work code, ask first whether you are allowed to use it.'],
    ],
    choice: {
      intro: 'There are two ways to use Frontdesk, with the same code. An invite puts you on a relay that you share with other people. You can also run everything yourself. You can start with the first and move later: you pair the phone again.',
      head: ['', 'Your host\'s relay, by invite', 'Your own'],
      rows: [
        ['Who is on it', 'Your host, and up to 50 people they invited. Each has a mailbox of their own, and no guest can open or list another one.', 'You, and nobody you did not invite.'],
        ['Who could read your sessions', 'The relay cannot. Your host could, by changing the phone page or the code: you trust them, not only the lock.', 'Nobody else through Frontdesk, as long as your server, your page and your copy of the code are yours alone.'],
        ['What the host can see', 'The name on your invite, when your Mac last reported, your internet address, and how large your messages are.', 'There is no other host.'],
        ['What you need', 'An invite.', 'A server with Docker, two names for it, and a static host for the page. One part, `vps-edge`, is not public: ask your host for access to it. See "A server of your own" below.'],
        ['How it ends', 'Your host can end it at any time: your mailbox is deleted. You can leave at any time too: see "Take it off" below.', 'When you switch it off.'],
      ],
    },
    needs: [
      ['A Mac and an iPhone', 'There is no version for Windows, Linux or Android. One Mac goes with one phone. While the Mac sleeps or its lid is closed, nothing arrives.'],
      ['A Claude account with Claude Code', 'Your sessions use your own plan. Frontdesk itself costs nothing.'],
      ['On the Mac: Homebrew, Node, herdr, git, the GitHub command line', 'herdr is the terminal that holds your sessions. Frontdesk sees a session only when it runs in herdr.'],
      ['On the phone: one new app, Bark', 'It shows the notifications. It is a free app from an independent maker, not from us. Its server learns that a push came and the address of your phone page, never what the push is about: a push says only "Test" and an id.'],
      ['From your host: an invite', 'Your host is the person who runs the relay for you. The code is public, the invite is a secret. Treat it like a password.'],
    ],
    permissions: [
      ['iPhone', 'Notifications for Bark', 'Yes', 'Without it you hear nothing.'],
      ['iPhone', 'Time Sensitive notifications for Bark', 'Yes', 'So a question gets through a Focus.'],
      ['iPhone', 'Camera, photos, Critical Alerts for Bark', 'No', 'Nothing here needs them.'],
      ['Mac', 'A background item', 'Yes', 'macOS tells you that one was added. That is Frontdesk.'],
      ['Mac', 'Access to Desktop, Documents or Downloads', 'Better not', 'macOS may ask if your projects are there. Keep them in a folder such as `~/code`.'],
      ['Mac', 'Your password', 'Homebrew only', 'Frontdesk never asks for it.'],
    ],
  },

  roles: [
    { id: 'use', name: 'I want to use it', time: 'about 30 minutes', text: 'You answer your sessions from the phone, and update now and then. You change no code.' },
    { id: 'change', name: 'I want to change it', time: 'about an afternoon', text: 'You do all of "use it" first. Then you add the tools, the other apps and the tests.' },
  ],

  parts: [
    {
      id: 'use-phone', role: 'use', title: 'On the phone: notifications', steps: [
        { who: 'you', title: 'Install Bark', text: 'Open [Bark - Custom Notifications](https://apps.apple.com/app/bark-custom-notifications/id1403753865) in the App Store. Other apps are called Bark too, one of them for parents: take the one from this link.' },
        { who: 'you', title: 'Open Bark and allow notifications', text: 'Tap Allow when it asks. Then open Settings, Notifications, Bark on the iPhone and switch on Time Sensitive Notifications.' },
        { who: 'you', title: 'Copy your address from Bark', text: 'The first screen shows addresses that start with `https://api.day.app/`. Copy the first one and send it to your Mac, for example with AirDrop to yourself. It is a secret: whoever has it can send you pushes.' },
      ],
    },
    {
      id: 'use-mac', role: 'use', title: 'On the Mac: install and set up', steps: [
        { who: 'agent', title: 'Install the tools', text: 'No Homebrew yet? Get it from [brew.sh](https://brew.sh) first.', cmd: 'brew install node herdr git gh\nbrew install --cask claude-code', see: 'Both commands end without an error.' },
        { who: 'you', title: 'Sign in, once each', text: 'Log in to Claude in the first program and leave it with `/exit`. In the second, choose GitHub.com, then HTTPS, then Yes, then the web browser.', cmd: 'claude\ngh auth login', see: '`gh auth status` says you are logged in.' },
        { who: 'agent', title: 'Get Frontdesk', text: 'The code is public, so you need no access from your host.', cmd: `gh repo clone ${REPO}/frontdesk ~/frontdesk`, see: 'A folder named `frontdesk` in your home folder.' },
        { who: 'agent', title: 'Make a sample project', text: 'Start with something you can afford to lose. Frontdesk sees only the folders you name, so your real projects stay out of it for now.', cmd: 'mkdir -p ~/frontdesk-test/hello', see: 'A folder `frontdesk-test` in your home folder, with an empty project `hello` in it.' },
        { who: 'you', title: 'Run the setup', text: 'It asks four things: your invite, the folder of your projects (answer `~/frontdesk-test`), the address from Bark, and whether a test push arrived. The two secrets stay hidden while you paste them.', cmd: 'cd ~/frontdesk\nnode bin/frontdesk.mjs setup', see: 'A push that says "Test", then the address of your phone page. Leave this window open.' },
      ],
    },
    {
      id: 'use-pair', role: 'use', title: 'Pair the phone', steps: [
        { who: 'you', title: 'Put Frontdesk on the Home Screen', text: 'Open the address that the Mac shows in Safari on the iPhone. Tap Share, then Add to Home Screen, then Add. Close Safari and open Frontdesk from its new icon, the bell.', see: 'Frontdesk asks for a code of 8 digits.' },
        { who: 'you', title: 'Type the code', text: 'Press Enter on the Mac. It shows a code. Type it on the phone and tap Pair.', see: 'Six letters on the phone, and six on the Mac.' },
        { who: 'you', title: 'Compare the letters yourself', text: 'Only if all six are the same: tap They match on the phone, then type `y` on the Mac. If they differ, tap They differ and type `n`: someone may be in between. Never let an agent do this step.', see: 'The Mac says "Done", and the phone shows its first page.' },
      ],
    },
    {
      id: 'use-try', role: 'use', title: 'Try it with the sample project', steps: [
        { who: 'you', title: 'Start a session', text: 'Start herdr first, then type the other two lines inside it. Claude Code asks whether you trust the folder: choose Yes.', cmd: 'herdr\ncd ~/frontdesk-test/hello\nclaude', see: 'The session is on the phone, under Sessions, within a few seconds.' },
        { who: 'you', title: 'Make it ask you something', text: 'Type this to Claude, then leave the question on the Mac alone. If Claude makes the file without asking, press Shift+Tab until the line under the text box no longer says auto or accept edits, and ask for `hello-2.txt`.', cmd: 'Create a file hello.txt with one friendly line in it.', see: 'The question is on the phone, under Needs you, within about half a minute. A push follows. It can take 2 minutes while you are using the Mac.' },
        { who: 'you', title: 'Answer from the phone', text: 'Tap Allow. Then ask for one more file and tap Deny, to see that too.', see: 'After Allow, Claude goes on by itself on the Mac, and the file is in `~/frontdesk-test/hello`. After Deny, there is no second file.' },
        { who: 'you', title: 'Add your real projects, when you trust it', text: 'Run the setup again. At the folders, type the ones you want, with commas between them, for example `~/frontdesk-test, ~/code`. Press Enter at the two secrets to keep them, and type `y` when the test push arrives.', cmd: 'cd ~/frontdesk\nnode bin/frontdesk.mjs setup', see: 'Sessions in those folders show on the phone too.' },
      ],
    },
    {
      id: 'use-daily', role: 'use', title: 'Every day', table: {
        head: ['You want to', 'Do this'], rows: [
          ['Answer a question', 'Open Frontdesk from the bell on the Home Screen. The push only tells you that something waits: a tap on it opens your browser, and that page cannot show your sessions.'],
          ['Put a note away', 'Tap Clear on it. That only removes the note: nothing happens on the Mac.'],
          ['Stop a LaunchBox task', 'On the phone page, under Projects: tap Hold, then Stop beside the task, twice. LaunchBox hands the task back, and nothing starts in that project until the hold is lifted.'],
          ['Have some quiet', 'Settings on the phone page, Mute 1 hour or Mute until 07:00.'],
          ['Get the newest version', '`cd ~/frontdesk && node bin/frontdesk.mjs update`. The phone page updates by itself when your host puts up a new one.'],
          ['See if it runs', '`node bin/frontdesk.mjs service status`, then `node bin/frontdesk.mjs status`.'],
          ['Use another phone', '`node bin/frontdesk.mjs pair --reset`. The old phone is cut off first.'],
          ['Take it off', '`node bin/frontdesk.mjs service uninstall`. Then move the folders `~/frontdesk` and `~/.frontdesk` to the Trash, delete the bell and Bark from the phone, and tell your host.'],
        ],
      },
    },
    {
      id: 'use-help', role: 'use', title: 'When something is wrong', table: {
        head: ['You see', 'What it means'], rows: [
          ['No push for a question', 'If you used the Mac in the last minute, a push waits 2 minutes. After that: is Bark allowed to notify, is a mute on, does a Focus block it?'],
          ['"Laptop offline" on the phone', 'The Mac sleeps, its lid is closed, or it has no network.'],
          ['No sessions on the phone', 'The session is not in herdr, or its project is not in a folder you named. Run setup again to change the folders; Enter keeps the two secrets.'],
          ['"You are in the browser"', 'Open Frontdesk from the bell on the Home Screen, not from Safari.'],
          ['"herdr cannot be reached"', 'Start herdr. If it is running, look at its version with `herdr --version`: Frontdesk was tested with 0.9.1.'],
          ['Anything else', 'Read the last lines of `~/.frontdesk/personal/broker.log`. It holds no keys, so you can show it to your host. It can name your projects.'],
        ],
      },
    },
    {
      id: 'change-tools', role: 'change', title: 'The tools and the code', intro: 'First do everything in "I want to use it", with one change: put the code in `~/mydevelopment/frontdesk`, not in `~/frontdesk`. The page checks look for the tools beside it.', steps: [
        { who: 'agent', title: 'Add the tools', text: 'LaunchBox needs Node 26 or newer. Its Touch ID helper is built on your Mac, with Apple\'s command line tools. `bd` keeps the list of tasks. If the first command says the tools are already installed, that is fine.', cmd: 'xcode-select --install\nbrew install beads\nnode --version', see: 'v26 or newer.' },
        { who: 'agent', title: 'Get the other apps', text: 'LaunchBox is public. `vps-edge` and `ai-skills` are not: your host must give your GitHub account access to them.', cmd: `cd ~/mydevelopment\ngh repo clone ${REPO}/LaunchBox\ngh repo clone ${REPO}/vps-edge\ngh repo clone ${REPO}/ai-skills skills`, see: 'Four folders side by side: `frontdesk`, `LaunchBox`, `vps-edge`, `skills`.' },
      ],
    },
    {
      id: 'change-launchbox', role: 'change', title: 'LaunchBox', intro: 'LaunchBox runs Claude Code tasks on a schedule, with nobody watching. **It can run code on your Mac while you are away.** Nothing runs until you switch a project on yourself, with Touch ID.', steps: [
        { who: 'agent', title: 'Install it', cmd: 'cd ~/mydevelopment/LaunchBox\n./install.sh', see: '"launchbox running". From now on it starts at every login.' },
        { who: 'you', title: 'Open it', text: 'Always open it this way. A bookmark has no key and shows a warning.', cmd: 'node bin/launchbox.mjs open', see: 'The LaunchBox page in your browser. It may ask for Touch ID once, to approve its own limits.' },
        { who: 'you', title: 'Let Frontdesk watch it', text: 'Run the setup again. Press Enter for each answer you keep, and type `y` when the test push arrives.', cmd: 'cd ~/mydevelopment/frontdesk\nnode bin/frontdesk.mjs setup', see: '"LaunchBox is on this Mac, so Frontdesk watches it too."' },
        { who: 'you', title: 'Switch a project on, or leave it off', text: 'In LaunchBox, a project runs tasks only after you activate it. Never let an agent do this for you. To take LaunchBox off again: `./uninstall.sh` in its folder. That stops it and deletes its data and schedules. The folder with the code stays.' },
      ],
    },
    {
      id: 'change-tests', role: 'change', title: 'The tests', intro: 'Run them once before you change anything, so you know they pass on your Mac.', steps: [
        { who: 'agent', title: 'Frontdesk', cmd: 'cd ~/mydevelopment/frontdesk\nnpm test', see: '`fail 0`, after about a minute.' },
        { who: 'agent', title: 'The phone page, in a real browser engine', text: 'The browser comes from the `skills` folder. Leave the lid open: a sleeping Mac makes a check fail.', cmd: 'cd ~/mydevelopment/skills && npm install && npx playwright install webkit\ncd ~/mydevelopment/frontdesk && node scripts/ui-check.mjs', see: '"all checks passed", after about 3 minutes. The pictures are in `shots/`.' },
        { who: 'agent', title: 'LaunchBox and the server', cmd: 'cd ~/mydevelopment/LaunchBox && npm install && npm test\ncd ~/mydevelopment/vps-edge && npm test', see: 'No failure in either.' },
      ],
    },
    {
      id: 'change-work', role: 'change', title: 'Make a change', steps: [
        { who: 'agent', title: 'Work beside the running copy', text: 'The service runs from your main folder. Work in a copy of your own, so a half-done change never runs.', cmd: 'cd ~/mydevelopment/frontdesk\ngit worktree add .worktrees/my-change -b my-change' },
        { who: 'agent', title: 'Read before you write', text: 'The designs and plans are in `docs/superpowers/`. For the look of the phone page: `relay/web/system.css`, and `dense-product-ui` in the `skills` folder.' },
        { who: 'agent', title: 'Test first', text: 'Write the test, see it fail, then make it pass. After that, break the thing it guards and see the test fail again. A test that never failed proves nothing.' },
        { who: 'you', title: 'Ask for a review', text: 'You push to a copy of the repo in your own GitHub account, and the pull request asks for your change from there.', cmd: 'gh repo fork --remote --remote-name fork\ngit push -u fork my-change\ngh pr create' },
      ],
      rules: [
        'The Mac side listens on nothing. It only asks the relay.',
        'Nothing outside the folders a person named may reach a snapshot, a push or a log.',
        'A push says only "Test" and an id.',
        'Everything between the Mac and the phone is sealed. There is no switch to turn that off.',
        'No key, token, invite, real name or real address goes into the code, a test or a commit. In examples use `example.org` and made-up people.',
      ],
    },
    {
      id: 'change-server', role: 'change', title: 'A server of your own', intro: 'Only if you do not want to use your host\'s relay, or want to be a host yourself. You need a server with Docker and with ports 80 and 443 open, a name for the relay and one for pushes that both point at it, and a static host with https for the phone page. In the commands, replace `my-server` (its ssh name) and the `example.org` names.', steps: [
        { who: 'you', title: 'Set up the web server that all apps share', cmd: 'cd ~/mydevelopment/vps-edge\n./edge.sh my-server' },
        { who: 'you', title: 'Put the relay on it', cmd: 'cd ~/mydevelopment/frontdesk\ndeploy/deploy.sh my-server relay.example.org push.example.org https://page.example.org\ndeploy/token.sh my-server', see: '"the relay answers over https".' },
        { who: 'you', title: 'Put the phone page on the static host', text: 'Upload everything in the folder that this makes. Use an address that serves nothing else: another page there could use the phone\'s keys.', cmd: 'deploy/page.sh https://relay.example.org ~/Desktop/frontdesk-page' },
        { who: 'you', title: 'Finish by the sheet', text: 'Your own push server, the pairing and 20 checks on the phone are in `docs/phone-test-sheet.md`.' },
      ],
    },
    {
      id: 'change-host', role: 'change', title: 'Give Frontdesk to someone else', intro: 'You are their host then. They use your relay and your phone page, with a mailbox of their own that only their Mac and their phone can open. You need the server and the page of the part above. Before you begin, tell them the warning at the top about whoever hosts the page: that is you.', steps: [
        { who: 'you', title: 'Make their invite', text: '`jane` is one short word for the person.', cmd: 'cd ~/mydevelopment/frontdesk\nnode bin/frontdesk.mjs invite jane', see: 'The place of their invite: `~/.frontdesk/invites/jane.txt`.' },
        { who: 'you', title: 'Give them two things', text: 'Their invite in a private message, and this guide. Then delete the file of the invite. They need no access to the repo, and it is safer to give none: whoever can push to it can run code on every Mac that updates from it.' },
        { who: 'you', title: 'Put up the demo, if they want a look first', text: 'It is the real phone page with made-up sessions, as a phone and as a laptop. Upload it to an address of its own, never the address of the real page. Make it again whenever you change the phone page.', cmd: 'deploy/demo.sh ~/Desktop/frontdesk-demo' },
        { who: 'you', title: 'See who uses your relay', text: 'It lists each person and the last report from their Mac, never what is in it. For a lost invite, add `--again` to the name: they get a new one and the old one stops. They run the setup again and paste it. If someone else may have the old one, remove the person and invite them anew: only that cuts off a phone that was paired with it.', cmd: 'node bin/frontdesk.mjs invite' },
        { who: 'you', title: 'When you change the page', text: 'Upload it before you push the code, because a page can show the reports of older versions, not of newer ones. You upload it once and everybody has it. Someone whose Mac runs a version that is too old for it sees on the phone how to update.' },
        { who: 'you', title: 'To end it', text: 'Their Mac and phone are cut off at once, and their mailbox and invite are deleted. Yours stays as it is.', cmd: 'node bin/frontdesk.mjs invite --remove jane' },
      ],
    },
  ],

  agent: {
    title: 'Let an agent do it',
    text: 'An agent can do the steps marked Agent. The steps marked You need your eyes, your phone or a secret. Paste this into Claude Code:',
    prompt: 'Help me set up Frontdesk. Read docs/setup/SETUP.md in the frontdesk repo (get the repo first if it is not there: gh repo clone mostprovikki/frontdesk ~/frontdesk). Show me "Read this first" in full and wait for my yes. Ask whether I want to use it or to change it. Then go step by step: do the steps marked [Agent] and check what each one should show. At a step marked [You], tell me exactly what to do and wait. Never ask me for the invite, the Bark address or a pairing code, never read or print ~/.frontdesk, never answer the pairing question, and never activate a LaunchBox project.',
  },
};
