// The station desk simulates a shift. Embedded games supply their own observations instead.
export class Traffic {
  constructor(radio, onSituation) {
    this.radio = radio;
    this.onSituation = onSituation;
    this.automatic = true;
    this.pace = 1;
    this.view = 'drift';
    this.angle = Math.random() * Math.PI * 2;
    this.sequence = 0;
    this.stagedCargo = null;
    this.suspectDrive = null;
    this.sampleSnapshot = null;
    this.onSettled = ({ detail }) => {
      if (this.radio.running && !this.waitingForSight && detail.reason !== 'awaiting-witness' &&
          this.run?.thread === detail.thread && this.expected === detail.event)
        this.schedule();
    };
    radio.addEventListener('settled', this.onSettled);
  }
  start(id, sample = false) {
    this.cancel();
    const pack = this.radio.pack;
    const scenarios = pack.scenarios;
    const sameSample = sample && this.sampleSnapshot?.scenario.id === id;
    const nextId = this.stagedCargo && Math.random() < 0.72 ? 'arrival' : null;
    const scenario = scenarios.find(s => s.id === (id || nextId)) || scenarios[Math.floor(Math.random()*scenarios.length)];
    const data = Object.fromEntries(scenario.fields.map(field => {
      const values = pack.slots[field];
      return [field, values[Math.floor(Math.random()*values.length)]];
    }));
    let steps = scenario.steps.map(step => Array.isArray(step) ? step[Math.floor(Math.random()*step.length)] : step).filter(Boolean);
    if (scenario.id === 'arrival' && this.stagedCargo) {
      data.cargo = this.stagedCargo;
      steps = ['traffic.inbound','berth.cargo_hold','berth.clear','ship.docked'];
    }
    if (scenario.id === 'heat' && data.side === this.suspectDrive)
      steps = ['drive.hot','flight.recalled'];
    const job = sameSample ? this.sampleSnapshot : { scenario, data, steps };
    if (sample) this.sampleSnapshot = job;
    this.run = { ...job, thread: pack.id + '-' + ++this.sequence, index: 0, sample };
    this.step();
  }
  step() {
    const run = this.run;
    if (!run || !this.radio.running) return;
    if (run.index >= run.steps.length) {
      const title = run.scenario.title;
      this.radio.forget(run.thread);
      this.run = null;
      this.expected = null;
      this.onSituation({ title, complete: true });
      if (this.automatic) this.timer = setTimeout(() => this.start(), this.pace*4400);
      return;
    }
    const event = run.steps[run.index++];
    const beat = this.radio.pack.events[event];
    // State on the deck and in the maintenance book outlives a conversation.
    if (event === 'tow.secured') this.stagedCargo = run.data.cargo;
    if (event === 'berth.clear' && run.data.cargo === this.stagedCargo) this.stagedCargo = null;
    if (event === 'drive.lingers') this.suspectDrive = run.data.side;
    if (event === 'flight.recalled') this.suspectDrive = null;
    const [operator, observer] = beat.crew;
    // The rig turns through two offset sightlines. Nearby updates share a sightline.
    this.angle += 0.40 + Math.random()*0.60;
    const operatorSees = Math.cos(this.angle) > -0.16;
    const observerSees = Math.cos(this.angle - 1.92) > -0.48;
    let witnesses = [operatorSees && operator, observerSees && observer].filter(Boolean);
    let cue = Math.sin(this.angle + 0.55) > -0.15;
    if (this.view === 'ask') { witnesses = [observer]; cue = true; }
    if (this.view === 'report') { witnesses = [observer]; cue = false; }
    if (this.view === 'shared') witnesses = [operator, observer];
    // Following an unseen change, a second look supplies the missing witness.
    const reveal = !witnesses.length;
    this.waitingForSight = reveal;
    this.expected = event;
    this.onSituation({ title: run.scenario.title, label: beat.label, data:run.data, event, witnesses, cue });
    this.radio.send({ v:1, event, thread:run.thread, data:run.data, witnesses, cue,
      busy: this.view === 'drift' && Math.cos(this.angle*0.8) < -0.64 });
    if (reveal) this.reveal = setTimeout(() => {
      if (this.run !== run || this.expected !== event) return;
      clearTimeout(this.timer);
      this.waitingForSight = false;
      this.onSituation({ title:run.scenario.title, label:beat.label, data:run.data, event, witnesses:[observer], cue:true });
      this.radio.send({ v:1, event, thread:run.thread, witnesses:[observer], cue:true });
    }, 1500);
  }
  schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.step(), this.pace*(this.run?.sample ? 2500 : 1850));
  }
  setAuto(value) {
    this.automatic = value;
    if (!this.run) {
      clearTimeout(this.timer);
      if (value && this.radio.running) this.start();
    }
  }
  cancel() {
    clearTimeout(this.timer);
    clearTimeout(this.reveal);
    const thread = this.run?.thread;
    this.run = null;
    this.expected = null;
    this.waitingForSight = false;
    if (thread) this.radio.forget(thread);
  }
  dispose() {
    this.cancel();
    this.radio.removeEventListener('settled', this.onSettled);
  }
}
