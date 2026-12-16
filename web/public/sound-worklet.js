// Plays the blocks of sound that sound.js sends, and asks for more. If the
// game is late (a map loads), it plays silence.

const FRAMES = 128; // what the browser asks for at a time

class Sound extends AudioWorkletProcessor {
	constructor({ processorOptions: { ahead } }) {
		super();
		this.blocks = [];
		this.position = 0; // in the first block
		this.running = true;
		this.port.onmessage = ({ data }) => {
			if (data === 'stop') {
				this.running = false;
			} else {
				this.blocks.push(data);
			}
		};
		this.port.postMessage(ahead);
	}

	process(inputs, [output]) {
		const [block] = this.blocks;
		if (block) {
			output.forEach((channel, index) => channel.set(block[index].subarray(this.position, this.position + FRAMES)));
			this.position += FRAMES;
			if (this.position >= block[0].length) {
				this.blocks.shift();
				this.position = 0;
				this.port.postMessage(1);
			}
		}
		return this.running;
	}
}

registerProcessor('etjs-sound', Sound);
