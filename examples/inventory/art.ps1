# Original vector artwork for the Tidemark sample. Run with PowerShell on Windows.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
function Paint-Surface($file,$width,$height,[scriptblock]$draw) {
  $bmp=[Drawing.Bitmap]::new($width,$height)
  $g=[Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode='AntiAlias'
  & $draw
  $bmp.Save((Join-Path $PSScriptRoot "$file.png"),[Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose()
  $bmp.Dispose()
}
function Solid($rgb) { [Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml("#$rgb")) }
function Stroke($rgb,$width=1) { [Drawing.Pen]::new((Solid $rgb),$width) }
function Gradient($from,$to,$width,$height) {
  [Drawing.Drawing2D.LinearGradientBrush]::new([Drawing.Rectangle]::new(0,0,$width,$height),(Solid $from).Color,(Solid $to).Color,75)
}
function Frame-Box($x,$y,$w,$h,$r,$fill,$edge) {
  $shape=[Drawing.Drawing2D.GraphicsPath]::new()
  $shape.AddArc($x,$y,$r,$r,180,90)
  $shape.AddArc(($x+$w-$r),$y,$r,$r,270,90)
  $shape.AddArc(($x+$w-$r),($y+$h-$r),$r,$r,0,90)
  $shape.AddArc($x,($y+$h-$r),$r,$r,90,90)
  $shape.CloseFigure()
  $g.FillPath($fill,$shape)
  $g.DrawPath((Stroke $edge 2),$shape)
  $shape.Dispose()
}
function Gem-Shape($color,$xy) {
  $points=for($i=0;$i -lt $xy.Length;$i+=2){[Drawing.Point]::new($xy[$i],$xy[$i+1])}
  $g.FillPolygon((Solid $color),[Drawing.Point[]]$points)
}
function Spark-At($x,$y,$r,$color) {
  Gem-Shape $color @($x,($y-$r),($x+$r*0.22),($y-$r*0.22),($x+$r),$y,($x+$r*0.22),($y+$r*0.22),$x,($y+$r),($x-$r*0.22),($y+$r*0.22),($x-$r),$y,($x-$r*0.22),($y-$r*0.22))
}
Paint-Surface 'Night' 1280 720 {
  $g.FillRectangle((Gradient '102839' '091522' 1280 720),0,0,1280,720)
  for($i=0;$i -lt 24;$i++){
    $g.DrawEllipse((Stroke '183443'),(725-$i*18),(-320-$i*14),(690+$i*33),(625+$i*31))
    $g.DrawEllipse((Stroke '162f40'),(-650-$i*22),(300-$i*14),(900+$i*34),(600+$i*34))
  }
  $g.DrawLine((Stroke '49606a'),70,126,1210,126)
  Spark-At 640 126 9 'dca85b'
  Spark-At 79 76 26 'f7ce83'
  $g.DrawEllipse((Stroke 'dca85b' 2),60,57,38,38)
  $g.DrawEllipse((Stroke '997953'),49,46,60,60)
}
Paint-Surface 'Ledger' 530 504 {
  Frame-Box 2 2 526 500 32 (Gradient '18364a' '12273a' 530 504) '3b5360'
  $g.DrawLine((Stroke '38586a'),27,65,502,65)
  for($i=0;$i -lt 6;$i++){
    $y=78+$i*64
    if($i -eq 0){Frame-Box 17 $y 496 58 14 (Solid '24505a') '4e9b93'}
    else{$g.DrawLine((Stroke '284457'),29,($y+59),499,($y+59))}
  }
}
Paint-Surface 'Cabinet' 586 504 {
  Frame-Box 2 2 582 500 32 (Gradient '1b4151' '12243a' 586 504) '3c5968'
  foreach($r in 100,103,126){$g.DrawEllipse((Stroke '386172'),(293-$r),(181-$r),($r*2),($r*2))}
  foreach($i in 0..39){
    $a=$i*[Math]::PI/20
    $x=[Math]::Cos($a)
    $y=[Math]::Sin($a)
    $g.DrawLine((Stroke '508382'),(293+$x*114),(181+$y*114),(293+$x*118),(181+$y*118))
  }
  Spark-At 135 181 8 '64968f'
  Spark-At 451 181 8 '64968f'
}
Paint-Surface 'Prism' 276 258 {
  $g.FillEllipse((Solid '10293b'),69,226,138,15)
  Gem-Shape '0e2637' @(138,11,214,80,187,176,138,222,82,178,59,80)
  Gem-Shape '72ebd5' @(138,4,211,78,185,171,138,213,85,169,64,78)
  Gem-Shape '258b98' @(64,78,103,88,138,213,85,169)
  Gem-Shape 'adf6da' @(138,4,103,88,64,78)
  Gem-Shape '37b2ae' @(138,4,211,78,174,92)
  Gem-Shape '1d6d88' @(211,78,185,171,138,213,174,92)
  Gem-Shape '49d3bf' @(103,88,174,92,138,213)
  Gem-Shape '86ebc7' @(103,88,174,92,145,130)
  Gem-Shape 'e4fff1' @(138,4,121,56,74,74)
  Gem-Shape 'ffe3a1' @(52,132,92,174,138,185,186,173,220,132,192,185,138,212,81,184)
  Gem-Shape 'b4763c' @(52,132,81,184,138,212,138,198,88,179)
  Gem-Shape 'f9b765' @(138,198,189,180,220,132,192,185,138,212)
  Gem-Shape 'b0753a' @(138,158,161,187,138,224,115,187)
  Gem-Shape 'ffdfa0' @(138,158,160,186,138,213,116,186)
  Gem-Shape '2f827e' @(138,170,150,186,138,201,126,186)
  Spark-At 103 84 29 'f5ffed'
  Spark-At 215 39 14 'ffdfa0'
  Spark-At 40 116 10 '79e0c5'
  Spark-At 55 49 6 'ffdfa0'
  Spark-At 231 119 9 'dcfff5'
}
Paint-Surface 'Amber' 368 62 {
  Frame-Box 2 2 364 58 25 (Gradient 'ffe6a0' 'e4a248' 368 62) 'ffdb8d'
  Spark-At 36 31 9 '8f5927'
  Spark-At 332 31 9 '8f5927'
}
Paint-Surface 'Purse' 184 52 {
  Frame-Box 2 2 180 48 46 (Solid '132a3a') '456170'
  $g.FillEllipse((Solid 'ebb555'),19,12,28,28)
  $g.DrawEllipse((Stroke 'ffe9ad' 2),22,15,22,22)
  Spark-At 33 26 8 'a96831'
}
