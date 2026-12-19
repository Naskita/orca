#define NOMINMAX
#include <windows.h>
#include <d3d11.h>
#include <d3dcompiler.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <wrl/client.h>
#include <cstdio>
#include <cmath>
#include <fstream>
#include <algorithm>
#include <cstdint>
#include <cstring>
#include <vector>
#include <stdexcept>
using namespace Microsoft::WRL;
constexpr int W=1280,H=720,FPS=30,frames=150;
#define OK(expr) do{HRESULT res=(expr);if(FAILED(res)){printf("error at %d: %08X\n",__LINE__,(unsigned)res);throw std::runtime_error(#expr);}}while(0)
void check(bool v,const char* what){if(!v)throw std::runtime_error(what);printf("PASS %s\n",what);}
ComPtr<ID3DBlob> shader(const char* tag,const char* kind){
 ComPtr<ID3DBlob> out,log;
 HRESULT h=D3DCompileFromFile(L"dusk.hlsl",nullptr,nullptr,tag,kind,D3DCOMPILE_ENABLE_STRICTNESS,0,&out,&log);
 if(log)printf("%s\n",(char*)log->GetBufferPointer());
 OK(h);return out;
}
class Scene {
 ComPtr<ID3D11Device> dev;
 ComPtr<ID3D11DeviceContext> ctx;
 ComPtr<ID3D11Texture2D> surface,readback;
 ComPtr<ID3D11RenderTargetView> target;
 ComPtr<ID3D11VertexShader> vert;
 ComPtr<ID3D11PixelShader> pix;
 ComPtr<ID3D11Buffer> clockbuf;
public:
 Scene(){
  D3D_FEATURE_LEVEL level;
  OK(D3D11CreateDevice(nullptr,D3D_DRIVER_TYPE_HARDWARE,nullptr,0,nullptr,0,D3D11_SDK_VERSION,&dev,&level,&ctx));
  ComPtr<IDXGIDevice> dxgi; ComPtr<IDXGIAdapter> gpu; DXGI_ADAPTER_DESC desc{};
  OK(dev.As(&dxgi));OK(dxgi->GetAdapter(&gpu));OK(gpu->GetDesc(&desc));
  printf("D3D11 adapter: %ls vendor 0x%04x feature %x\n",desc.Description,desc.VendorId,(unsigned)level);
  check(desc.VendorId!=0x1414,"hardware adapter");
  D3D11_TEXTURE2D_DESC tex{};tex.Width=W;tex.Height=H;tex.MipLevels=1;tex.ArraySize=1;
  tex.Format=DXGI_FORMAT_R8G8B8A8_UNORM;tex.SampleDesc.Count=1;tex.BindFlags=D3D11_BIND_RENDER_TARGET;
  OK(dev->CreateTexture2D(&tex,nullptr,&surface));
  OK(dev->CreateRenderTargetView(surface.Get(),nullptr,&target));
  tex.BindFlags=0;tex.Usage=D3D11_USAGE_STAGING;tex.CPUAccessFlags=D3D11_CPU_ACCESS_READ;
  OK(dev->CreateTexture2D(&tex,nullptr,&readback));
  auto vs=shader("vs","vs_5_0"),ps=shader("ps","ps_5_0");
  OK(dev->CreateVertexShader(vs->GetBufferPointer(),vs->GetBufferSize(),nullptr,&vert));
  OK(dev->CreatePixelShader(ps->GetBufferPointer(),ps->GetBufferSize(),nullptr,&pix));
  D3D11_BUFFER_DESC bd{};bd.ByteWidth=16;bd.BindFlags=D3D11_BIND_CONSTANT_BUFFER;
  OK(dev->CreateBuffer(&bd,nullptr,&clockbuf));
  D3D11_VIEWPORT vp{0,0,float(W),float(H),0,1};
  ctx->RSSetViewports(1,&vp); ctx->OMSetRenderTargets(1,target.GetAddressOf(),nullptr);
  ctx->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
  ctx->VSSetShader(vert.Get(),nullptr,0);ctx->PSSetShader(pix.Get(),nullptr,0);
  ctx->PSSetConstantBuffers(0,1,clockbuf.GetAddressOf());
 }
 std::vector<uint8_t> draw(int frame){
  float time[4]={frame/float(FPS),float(W),float(H),frames/float(FPS)};
  ctx->UpdateSubresource(clockbuf.Get(),0,nullptr,time,0,0);
  ctx->Draw(3,0);ctx->CopyResource(readback.Get(),surface.Get());
  D3D11_MAPPED_SUBRESOURCE m{};
  OK(ctx->Map(readback.Get(),0,D3D11_MAP_READ,0,&m));
  std::vector<uint8_t> out(W*H*3/2);
  for(int y=0;y<H;y+=2){
   for(int x=0;x<W;x+=2){
    int r=0,g=0,b=0;
    for(int i=0;i<2;i++)for(int j=0;j<2;j++){
     auto p=(uint8_t*)m.pData+(y+i)*m.RowPitch+4*(x+j);
     out[(y+i)*W+x+j]=uint8_t(16+((47*p[0]+157*p[1]+16*p[2]+128)>>8));
     r+=p[0];g+=p[1];b+=p[2];
    }
    int uv=W*H+(y/2)*W+x;
    out[uv]=uint8_t(128+((-26*r-87*g+113*b+512)>>10));
    out[uv+1]=uint8_t(128+((112*r-102*g-10*b+512)>>10));
   }
  }
  ctx->Unmap(readback.Get(),0);return out;
 }
};
LONGLONG stamp(int f){return 10000000LL*f/FPS;}
void tests(Scene& scene){
 auto a=scene.draw(0),b=scene.draw(frames-1);
 check(a.size()==size_t(W*H*3/2),"NV12 frame size");
 auto lim=std::minmax_element(a.begin(),a.begin()+W*H);
 check(*lim.first>=16&&*lim.second<=235&&*lim.second-*lim.first>155,"luma range and contrast");
 int changes=0;
 for(int i=0;i<W*H;i++)if(abs(int(a[i])-int(b[i]))>=6)changes++;
 printf("pixels changed: %d\n",changes);
 check(changes>W*H/10,"scene motion");
 check(a==scene.draw(0),"deterministic redraw");
 check(stamp(frames)==50000000LL&&stamp(1)>0,"five seconds at 30fps");
}
void writeVideo(Scene& scene){
 OK(CoInitializeEx(nullptr,COINIT_MULTITHREADED));
 OK(MFStartup(MF_VERSION));
 {
  ComPtr<IMFSinkWriter> sink;
  ComPtr<IMFAttributes> cfg;OK(MFCreateAttributes(&cfg,2));
  OK(cfg->SetUINT32(MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS,TRUE));
  OK(cfg->SetUINT32(MF_SINK_WRITER_DISABLE_THROTTLING,TRUE));
  OK(MFCreateSinkWriterFromURL(L"dusk.mp4",nullptr,cfg.Get(),&sink));
  DWORD stream;
  for(int i=0;i<2;i++){
   ComPtr<IMFMediaType> typ;OK(MFCreateMediaType(&typ));
   OK(typ->SetGUID(MF_MT_MAJOR_TYPE,MFMediaType_Video));
   OK(typ->SetGUID(MF_MT_SUBTYPE,i?MFVideoFormat_NV12:MFVideoFormat_H264));
   OK(typ->SetUINT32(MF_MT_INTERLACE_MODE,MFVideoInterlace_Progressive));
   OK(MFSetAttributeSize(typ.Get(),MF_MT_FRAME_SIZE,W,H));
   OK(MFSetAttributeRatio(typ.Get(),MF_MT_FRAME_RATE,FPS,1));
   OK(MFSetAttributeRatio(typ.Get(),MF_MT_PIXEL_ASPECT_RATIO,1,1));
   OK(typ->SetUINT32(MF_MT_YUV_MATRIX,MFVideoTransferMatrix_BT709));
   OK(typ->SetUINT32(MF_MT_VIDEO_PRIMARIES,MFVideoPrimaries_BT709));
   if(!i){
    OK(typ->SetUINT32(MF_MT_AVG_BITRATE,5400000));
    OK(sink->AddStream(typ.Get(),&stream));
   }else{OK(sink->SetInputMediaType(stream,typ.Get(),nullptr));}
  }
  DWORD audio;
  for(int i=0;i<2;i++){
   ComPtr<IMFMediaType> typ;OK(MFCreateMediaType(&typ));
   OK(typ->SetGUID(MF_MT_MAJOR_TYPE,MFMediaType_Audio));
   OK(typ->SetGUID(MF_MT_SUBTYPE,i?MFAudioFormat_PCM:MFAudioFormat_AAC));
   OK(typ->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS,2));
   OK(typ->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND,48000));
   OK(typ->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE,16));
   OK(typ->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND,i?192000:16000));
   if(!i){OK(typ->SetUINT32(MF_MT_AAC_PAYLOAD_TYPE,0));OK(typ->SetUINT32(MF_MT_AAC_AUDIO_PROFILE_LEVEL_INDICATION,0x29));OK(sink->AddStream(typ.Get(),&audio));}
   else{OK(typ->SetUINT32(MF_MT_AUDIO_BLOCK_ALIGNMENT,4));OK(sink->SetInputMediaType(audio,typ.Get(),nullptr));}
  }
  int level=0;std::ifstream("level.txt")>>level;
  if(level<40||level>100)throw std::runtime_error("unverified exposure");
  OK(sink->BeginWriting());
  ComPtr<IMFSinkWriterEx> ex;
  if(SUCCEEDED(sink.As(&ex))){
   for(DWORD k=0;k<6;k++){
    GUID category;ComPtr<IMFTransform> mt;
    if(FAILED(ex->GetTransformForStream(stream,k,&category,&mt)))break;
    ComPtr<IMFAttributes> attrs;
    if(SUCCEEDED(mt->GetAttributes(&attrs))){
     WCHAR name[256]={};UINT32 len=0;
     if(SUCCEEDED(attrs->GetString(MFT_FRIENDLY_NAME_Attribute,name,256,&len)))printf("MFT %ls\n",name);
    }
   }
  }
  for(int frame=0;frame<frames;frame++){
   auto raw=scene.draw(frame<75?frame+9:frame-15);
   const double fade=std::min({1.0,(frame+1)/12.,(150-frame)/12.});
   for(int i=0;i<W*H;i++)raw[i]=uint8_t(16+(raw[i]-16)*fade*(i<W*365?level/100.:1.));
   for(int i=W*H;i<W*H*3/2;i++)raw[i]=uint8_t(128+(raw[i]-128)*fade);
   // Custom five-by-seven bitmap lettering, no system font fallback.
   const int glyphs[][7]={{30,17,17,17,17,17,30},{17,17,17,17,17,17,14},{15,16,16,14,1,1,30},{17,18,20,24,20,18,17}};
   for(int g=0;g<4;g++)for(int y=0;y<28;y++)for(int x=0;x<20;x++)
    if(glyphs[g][y/4]&(16>>(x/4)))raw[(614+y)*W+72+g*32+x]=232;
   for(int x=72;x<192;x++)for(int y=660;y<668;y++){
    int i=(x-72)/40;raw[y*W+x]=i==0?156:i==1?199:90;
    int uv=W*H+y/2*W+(x&~1); raw[uv]=i==0?65:i==1?92:186;raw[uv+1]=i==0?174:i==1?144:110;
   }
   DWORD count=DWORD(raw.size());
   ComPtr<IMFMediaBuffer> buf;OK(MFCreateMemoryBuffer(count,&buf));
   BYTE* addr;OK(buf->Lock(&addr,nullptr,nullptr));
   memcpy(addr,raw.data(),count);OK(buf->Unlock());OK(buf->SetCurrentLength(count));
   ComPtr<IMFSample> sample;OK(MFCreateSample(&sample));OK(sample->AddBuffer(buf.Get()));
   OK(sample->SetSampleTime(stamp(frame)));OK(sample->SetSampleDuration(stamp(frame+1)-stamp(frame)));
   OK(sink->WriteSample(stream,sample.Get()));
   ComPtr<IMFMediaBuffer> pcm;OK(MFCreateMemoryBuffer(6400,&pcm));
   OK(pcm->Lock(&addr,nullptr,nullptr));
   for(int i=0;i<1600;i++){
    double t=(frame*1600+i)/48000.,u=fmod(t,1.);
    double phase=6.283185307*t;
    double tone=fade*(sin(phase*146.83)+sin(phase*220)+sin(phase*293.66))*670;
    if(u>=.5&&u<.58)tone+=sin(phase*960)*8100*exp(-32*(u-.5));
    ((short*)addr)[2*i]=((short*)addr)[2*i+1]=short(tone);
   }
   OK(pcm->Unlock());OK(pcm->SetCurrentLength(6400));
   ComPtr<IMFSample> sound;OK(MFCreateSample(&sound));OK(sound->AddBuffer(pcm.Get()));
   OK(sound->SetSampleTime(stamp(frame)));OK(sound->SetSampleDuration(stamp(frame+1)-stamp(frame)));
   OK(sink->WriteSample(audio,sound.Get()));
  }
  OK(sink->Finalize());
  printf("Finalized %d frames %dx%d at %dfps. H264 Media Foundation.\n",frames,W,H,FPS);
 }
 MFShutdown();CoUninitialize();
}
int main(int argc,char** argv){
 try{
  Scene s;
  if(argc==2&&strcmp(argv[1],"test")==0)tests(s);
  else if(argc==2&&strcmp(argv[1],"negative")==0){tests(s);check(stamp(frames)==40000000LL,"fixture demands four seconds");}
  else if(argc==2&&strcmp(argv[1],"render")==0)writeVideo(s);
  else return 2;
  return 0;
 }catch(const std::exception& ex){printf("FAIL %s\n",ex.what());return 1;}
}
