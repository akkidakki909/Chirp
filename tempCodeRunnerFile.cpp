#include<bits/stdc++.h>
using namespace std;

#define MAX 101

class Heap{
    int arr[MAX];
    int n;
    int comparisons;
    int swaps;
    bool built;
    bool sorted;

    public:
    Heap(){
        n=0;
        comparisons=0;
        swaps=0;
        built=false;
        sorted=false;
    }

    void swapvalues(int a, int b){
        int temp=arr[a];
        arr[a]=arr[b];
        arr[b]=temp;
        swaps++;
    }

    void maxheapify(int i, int heapsize){
        int largest=i;
        int left=2*i;
        int right=2*i+1;

        if(left<=heapsize){
            comparisons++;
            if(arr[left]>arr[largest]){
                largest=left;
            }
        }

        if(right<=heapsize){
            comparisons++;
            if(arr[right]>arr[largest]){
                largest=right;
            }
        }

        if(largest!=i){
            swapvalues(i,largest);
            maxheapify(largest,heapsize);
        }
    }

    void showheap(int heapsize){
        cout<<"Heap: ";
        for(int i=1;i<=heapsize;i++){
            cout<<arr[i]<<" ";
        }
        if(heapsize<n){
            cout<<"| Sorted: ";
            for(int i=heapsize+1;i<=n;i++){
                cout<<arr[i]<<" ";
            }
        }
        cout<<endl;
    }

    void enterlist(){
        cout<<"Enter number of elements (1 to "<<MAX-1<<"): ";
        cin>>n;

        if(n<1 || n>MAX-1){
            cout<<"Invalid number of elements"<<endl;
            n=0;
            built=false;
            sorted=false;
            return;
        }

        cout<<"Enter "<<n<<" integers:"<<endl;
        for(int i=1;i<=n;i++){
            cin>>arr[i];
        }

        comparisons=0;
        swaps=0;
        built=false;
        sorted=false;
        cout<<"List stored successfully"<<endl;
    }

    void buildmaxheap(){
        if(n==0){
            cout<<"No list entered yet"<<endl;
            return;
        }
        if(sorted){
            cout<<"List is already sorted, enter a new list"<<endl;
            return;
        }
        if(built){
            cout<<"Max heap is already built"<<endl;
            return;
        }

        for(int i=n/2;i>=1;i--){
            maxheapify(i,n);
        }
        built=true;
        cout<<"Max heap after building:"<<endl;
        showheap(n);
    }

    void heapsort(){
        if(n==0){
            cout<<"No list entered yet"<<endl;
            return;
        }
        if(sorted){
            cout<<"List is already sorted, enter a new list"<<endl;
            return;
        }

        if(!built){
            buildmaxheap();
        }

        int heapsize=n;
        int pass=1;

        while(heapsize>1){
            swapvalues(1,heapsize);
            heapsize--;
            maxheapify(1,heapsize);

            cout<<"Pass "<<pass<<": ";
            showheap(heapsize);
            pass++;
        }

        sorted=true;
        cout<<"Sorted list: ";
        for(int i=1;i<=n;i++){
            cout<<arr[i]<<" ";
        }
        cout<<endl;
    }

    void showcounts(){
        if(n==0){
            cout<<"No list entered yet"<<endl;
            return;
        }
        cout<<"Number of comparisons: "<<comparisons<<endl;
        cout<<"Number of swaps: "<<swaps<<endl;
    }

    void showlist(){
        if(n==0){
            cout<<"No list entered yet"<<endl;
            return;
        }
        cout<<"Current list: ";
        for(int i=1;i<=n;i++){
            cout<<arr[i]<<" ";
        }
        cout<<endl;
    }
};

int main(){
    Heap h;
    int choice;

    while(true){
        cout<<"\nMenu:"<<endl;
        cout<<"1. Enter list of integers"<<endl;
        cout<<"2. Build max heap"<<endl;
        cout<<"3. Perform heap sort"<<endl;
        cout<<"4. Display number of comparisons and swaps"<<endl;
        cout<<"5. Display current list"<<endl;
        cout<<"6. Exit"<<endl;
        cout<<"Enter your choice: ";
        cin>>choice;

        if(choice==1){
            h.enterlist();
        }
        else if(choice==2){
            h.buildmaxheap();
        }
        else if(choice==3){
            h.heapsort();
        }
        else if(choice==4){
            h.showcounts();
        }
        else if(choice==5){
            h.showlist();
        }
        else if(choice==6){
            cout<<"Exiting program"<<endl;
            break;
        }
        else{
            cout<<"Invalid choice!"<<endl;
        }
    }

    return 0;
}