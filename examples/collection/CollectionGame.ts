import { _decorator, Component, Label, Node, sys } from 'cc';
const {ccclass} = _decorator;

@ccclass('CollectionGame')
export class CollectionGame extends Component {
    static readonly mcpFields = ['coins','progress','owned','loaded','saved','selected','mistakes'];
    coins = 0;
    progress = 0;
    mistakes = 0;
    owned = false;
    loaded = false;
    saved = false;
    selected = false;
    private key = 'tide.collection.v1';
    private fault = false;
    private menu!: Node;
    private readonly route = [2, 4, 3];

    start() {
        this.menu = this.node.getChildByName('Inventory')!;
        if (typeof location !== 'undefined') {
            const args = new URLSearchParams(location.search);
            const slot = args.get('collectionSlot') || '';
            if (/^[a-f0-9-]{36}$/.test(slot)) {
                this.key += '.' + slot;
                this.fault = args.get('fault') === 'charge';
                if (args.get('clearSlot') === '1') sys.localStorage.removeItem(this.key);
            }
        }
        const data = sys.localStorage.getItem(this.key);
        if (data) {
            try {
                const {coins, owned} = JSON.parse(data);
                if ((!owned && coins === 150) || (owned === true && coins === 30)) {
                    this.coins = coins;
                    this.owned = !!owned;
                    this.progress = 3;
                    this.loaded = this.saved = true;
                }
            } catch { /* Corrupt progress starts a new round. */ }
        }
        const content = this.menu.getChildByPath('Items/View/Content')!;
        content.children.forEach((item,i) => item.on(Node.EventType.TOUCH_END, () => this.pick(i + 1), this));
        this.menu.getChildByName('Buy')!.on(Node.EventType.TOUCH_END, this.action, this);
        this.draw();
    }

    private pick(index:number) {
        if (this.owned) {
            this.selected = index === 1;
        } else if (this.progress < 3) {
            if (this.route[this.progress] !== index) {
                this.progress = 0;
                this.mistakes++;
            } else if (++this.progress === 3) {
                this.coins = 150;
                this.save();
            }
        }
        this.draw();
    }

    private action() {
        if (this.owned && this.selected) this.node.emit('examine');
        if (this.owned || this.coins < 120) return;
        this.coins -= this.fault ? 110 : 120;
        this.owned = true;
        this.save();
        this.draw();
    }

    private save() {
        const raw = JSON.stringify({coins:this.coins,owned:this.owned});
        sys.localStorage.setItem(this.key,raw);
        this.saved = sys.localStorage.getItem(this.key) === raw;
    }

    private draw() {
        const label = (path:string,value:string) => {
            this.menu.getChildByPath(path)!.getComponent(Label)!.string = value;
        };
        label('Coins',String(this.coins));
        label('Details/Type',this.owned ? 'OWNED    /    TIDE CRYSTAL' : 'TIDE    /    CHALLENGE');
        label('Details/Description',this.owned ? (this.selected ? 'Prism selected' : 'Select 01 from the collection') :
            this.progress === 3 ? 'Route complete!  +150 coins' : 'Trace the route in order');
        label('Buy/Text',this.owned ? (this.selected ? 'Examine relic' : 'Choose item 01') :
            this.progress === 3 ? 'Buy    /    120 coins' : '02   >   04   >   03');
        label('Capacity',this.progress === 3 ? (this.owned ? '1 / 24' : '0 / 24') : this.progress + ' / 3');
        label('ScrollHint',this.progress === 3 ? 'SCROLL  FOR  MORE' :
            this.mistakes && !this.progress ? 'TRY AGAIN   /   TAP 02' : 'TAP  ITEM  0' + this.route[this.progress]);
    }
}
