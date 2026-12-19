import { _decorator, animation, AudioSource, BoxCollider, Camera, Component, ERigidBodyType, EventTouch, Label, Node, RigidBody, screen, Vec3 } from 'cc';
const {ccclass}=_decorator;

@ccclass('RelicDisplay')
export class RelicDisplay extends Component {
    static readonly mcpFields=['open','angle','chimes','contacts','visits','trial'];
    open=false;
    angle=0;
    chimes=0;
    contacts=0;
    visits=0;
    trial=false;
    private body!:RigidBody;
    private controller!:animation.AnimationController;
    private sound!:AudioSource;
    private item!:Node;
    private menu!:Node;
    private panel!:Node;
    private stage!:Node;

    start(){
        this.menu=this.node.getChildByName('Inventory')!;
        this.panel=this.node.getChildByName('Exhibit')!;
        this.stage=this.node.scene.getChildByName('Gallery')!;
        this.item=this.stage.getChildByName('Relic')!;
        this.body=this.item.getComponent(RigidBody)!;
        this.controller=this.item.getChildByName('Spin')!.getComponent(animation.AnimationController)!;
        this.sound=this.item.getComponent(AudioSource)!;
        this.item.getComponent(BoxCollider)!.on('onCollisionEnter',this.hit,this);
        this.panel.getChildByName('Turn')!.on(Node.EventType.TOUCH_MOVE,this.rotate,this);
        this.panel.getChildByName('Turn')!.on(Node.EventType.TOUCH_END,this.release,this);
        this.panel.getChildByName('Turn')!.on(Node.EventType.TOUCH_CANCEL,this.release,this);
        this.panel.getChildByName('Try')!.on(Node.EventType.TOUCH_END,this.use,this);
        this.panel.getChildByName('Back')!.on(Node.EventType.TOUCH_END,this.back,this);
        if(this.node.getComponent('CollectionGame')){
            this.node.on('examine',this.enter,this);
        }else{
            this.menu.getChildByName('Buy')!.on(Node.EventType.TOUCH_END,this.enter,this);
            this.menu.getChildByPath('Details/Prism')!.on(Node.EventType.TOUCH_END,this.enter,this);
            this.menu.getChildByPath('Items/View/Content/Item01')!.on(Node.EventType.TOUCH_END,this.enter,this);
        }
        screen.on('window-resize',this.fit,this);
        this.back();
    }

    private fit(){
        if(!this.open)return;
        const ratio=screen.windowSize.width/screen.windowSize.height;
        const portrait=ratio<1;
        const w=portrait?640:1280;
        const h=portrait?Math.round(w/ratio):720;
        const camera=this.stage.getChildByName('Lens')!.getComponent(Camera)!;
        camera.fov=portrait?Math.max(48,2*Math.atan(.345/ratio)*180/Math.PI):49;
        const move=(name:string,x:number,y:number,s=1)=>{
            const n=this.panel.getChildByName(name)!;
            n.setPosition(x,y,0);n.setScale(s,s,1);
        };
        move('Title',0,h/2-(portrait?140:72),portrait?.82:1);
        move('Series',0,h/2-(portrait?88:28),portrait?.9:1);
        move('Back',-w/2+78,h/2-57);
        move('Try',0,64-h/2,portrait?.96:1);
        move('Turn',0,0,portrait?.65:1);
        move('Left',portrait?-210:-340,0);
        move('Right',portrait?210:340,0);
    }
    private back(){
        this.unscheduleAllCallbacks();
        this.sound.stop();
        this.open=false;
        this.menu.active=true;
        this.panel.active=false;
        this.stage.active=false;
        if(!this.node.getComponent('CollectionGame'))this.menu.getChildByPath('Buy/Text')!.getComponent(Label)!.string='Examine relic';
    }
    private enter(){
        this.open=true;
        this.visits++;
        this.angle=0;
        this.chimes=this.contacts=0;
        this.trial=false;
        this.menu.active=false;
        this.panel.active=true;
        this.stage.active=true;
        this.controller.setValue('use',false);
        this.body.type=ERigidBodyType.KINEMATIC;
        this.item.setPosition(0,1.78,0);
        this.item.getChildByName('Spin')!.setRotationFromEuler(0,0,0);
        this.fit();
    }
    private rotate(e:EventTouch){
        this.angle+=e.getDeltaX()*.55;
        this.item.getChildByName('Spin')!.setRotationFromEuler(0,this.angle,0);
    }
    private release(){
        this.body.type=ERigidBodyType.DYNAMIC;
        this.body.wakeUp();
    }
    private use(){
        if(this.trial)return;
        this.trial=true;
        this.controller.setValue('use',true);
        this.scheduleOnce(()=>{
            this.controller.setValue('use',false);
            this.trial=false;
        },1.1);
    }
    private hit(e:any){
        if(!this.open || e.otherCollider.node.name!=='Base')return;
        this.contacts++;
        if(!this.chimes){this.sound.play();this.chimes++}
    }
    onDestroy(){
        screen.off('window-resize',this.fit,this);
        this.item?.getComponent(BoxCollider)?.off('onCollisionEnter',this.hit,this);
    }
}
